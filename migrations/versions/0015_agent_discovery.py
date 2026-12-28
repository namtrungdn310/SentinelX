"""Provision nodes before their first connection and pin the chosen LB destination."""

import sqlalchemy as sa
from alembic import op

revision = "0015_agent_discovery"
down_revision = "0014_node_display_name"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("nodes", "ip_address", existing_type=sa.String(45), nullable=True)
    op.add_column("nodes", sa.Column("lb_backend_ip", sa.String(45), nullable=True))


def downgrade() -> None:
    if op.get_bind().scalar(sa.text(
        "SELECT count(*) FROM nodes WHERE ip_address IS NULL OR lb_backend_ip IS NOT NULL"
    )):
        raise RuntimeError("Migrate discovered addresses and LB selections before downgrade")
    op.drop_column("nodes", "lb_backend_ip")
    op.alter_column("nodes", "ip_address", existing_type=sa.String(45), nullable=False)
