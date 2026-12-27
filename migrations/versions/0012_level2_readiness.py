"""Exclusive LB ownership, durable drain and complete idempotent metric history."""

import os
from collections.abc import Sequence
from urllib.parse import urlsplit

import sqlalchemy as sa
from alembic import op

revision: str = "0012_level2_readiness"
down_revision: str | None = "0011_lb_control_plane"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("projects", sa.Column("lb_endpoint", sa.String(255)))
    op.create_unique_constraint("uq_projects_lb_endpoint", "projects", ["lb_endpoint"])
    op.add_column(
        "nodes",
        sa.Column("lb_admin_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
    )
    table = sa.table(
        "projects",
        sa.column("id", sa.Uuid()),
        sa.column("lb_config", sa.JSON()),
        sa.column("lb_endpoint", sa.String()),
    )
    owners: dict[str, str] = {}
    connection = op.get_bind()
    for row in connection.execute(sa.select(table.c.id, table.c.lb_config)):
        config = row.lb_config or {}
        raw = config.get("lb_url") or os.getenv("SENTINELX_DEFAULT_LB_URL")
        if config.get("enabled") and raw:
            parsed = urlsplit(raw.strip())
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username
                or parsed.password
                or parsed.query
                or parsed.fragment
                or parsed.path not in {"", "/"}
            ):
                raise RuntimeError(f"Correct the LB endpoint for project {row.id} before upgrade")
            host = parsed.hostname.lower().rstrip(".")
            host = f"[{host}]" if ":" in host else host
            port = parsed.port
            suffix = f":{port}" if port and port != (80 if parsed.scheme == "http" else 443) else ""
            endpoint = f"{parsed.scheme}://{host}{suffix}"
            if endpoint in owners:
                raise RuntimeError(
                    f"LB endpoint shared by projects {owners[endpoint]} and {row.id}; "
                    "disable one before upgrade"
                )
            owners[endpoint] = str(row.id)
            connection.execute(
                table.update().where(table.c.id == row.id).values(lb_endpoint=endpoint)
            )
    for name, kind in (
        ("top_process_name", sa.String(64)),
        ("top_process_pid", sa.Integer()),
        ("top_process_cpu_percent", sa.Float()),
        ("top_process_memory_percent", sa.Float()),
        ("top_process_count", sa.Integer()),
        ("top_process_cgroup", sa.String(128)),
    ):
        op.add_column("telemetry_metric_samples", sa.Column(name, kind))
    # Legacy retries have no separate identity: retain the newest row per observation.
    op.execute("""DELETE FROM telemetry_metric_samples WHERE id IN (
        SELECT id FROM (SELECT id,row_number() OVER (
            PARTITION BY node_id,observed_at ORDER BY id DESC
        ) ordinal FROM telemetry_metric_samples) ranked WHERE ordinal>1)""")
    op.create_unique_constraint(
        "uq_metric_node_observed", "telemetry_metric_samples", ["node_id", "observed_at"]
    )
    op.execute("UPDATE defense_actions SET expires_at=created_at WHERE expires_at IS NULL")
    op.alter_column(
        "defense_actions", "expires_at", existing_type=sa.DateTime(timezone=True), nullable=False
    )
    # Unsupported privileged actions are preserved for audit but disabled for future automation.
    op.execute(
        "UPDATE defense_policies SET enabled=false "
        "WHERE action_type IN ('RESTART_SERVICE','CLEAR_OS_CACHE','ADAPTIVE')"
    )


def downgrade() -> None:
    op.alter_column(
        "defense_actions", "expires_at", existing_type=sa.DateTime(timezone=True), nullable=True
    )
    op.drop_constraint("uq_metric_node_observed", "telemetry_metric_samples", type_="unique")
    for name in (
        "top_process_name",
        "top_process_pid",
        "top_process_cpu_percent",
        "top_process_memory_percent",
        "top_process_count",
        "top_process_cgroup",
    ):
        op.drop_column("telemetry_metric_samples", name)
    op.drop_column("nodes", "lb_admin_enabled")
    op.drop_constraint("uq_projects_lb_endpoint", "projects", type_="unique")
    op.drop_column("projects", "lb_endpoint")
    # Never re-enable old privileged policies on downgrade; that requires operator intent.
