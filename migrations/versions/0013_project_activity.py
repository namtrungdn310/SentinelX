"""Keep significant project activity across dashboard and Controller restarts."""

import sqlalchemy as sa
from alembic import op

revision = "0013_project_activity"
down_revision = "0012_level2_readiness"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "project_activity",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("project_id", sa.Uuid(), sa.ForeignKey("projects.id", ondelete="CASCADE")),
        sa.Column("node_id", sa.Uuid(), sa.ForeignKey("nodes.id", ondelete="CASCADE")),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("event", sa.String(40), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
    )
    # Only reconstruct events with a known timestamp. In particular, last_seen_at
    # is a heartbeat and cannot establish when a connection was lost.
    op.execute("""
        INSERT INTO project_activity (id, project_id, node_id, occurred_at, event, data)
        SELECT gen_random_uuid(), project_id, node_id, started_at, 'incident_alert',
               json_build_object('id', id, 'title', title, 'severity', severity)
        FROM incidents
        UNION ALL
        SELECT gen_random_uuid(), project_id, node_id, resolved_at, 'incident_update',
               json_build_object('id', id, 'title', title, 'status', status)
        FROM incidents WHERE resolved_at IS NOT NULL AND status IN ('RESOLVED','FALSE_POSITIVE')
        UNION ALL
        SELECT gen_random_uuid(), NULL, node_id, enrolled_at, 'node_enrolled', '{}'::json
        FROM agent_enrollments WHERE enrolled_at IS NOT NULL
        UNION ALL
        SELECT gen_random_uuid(), NULL, node_id, created_at, 'defense_action_created',
               json_build_object('id', id, 'action_type', action_type, 'target_ip', target_ip,
                                 'status', CASE WHEN status = 'SKIPPED' THEN status ELSE 'PENDING' END)
        FROM defense_actions
        UNION ALL
        SELECT gen_random_uuid(), NULL, node_id, coalesce(applied_at, agent_ack_at),
               'defense_action_updated',
               json_build_object('id', id, 'action_type', action_type, 'target_ip', target_ip,
                                 'status', CASE WHEN status = 'REVERTED' THEN 'APPLIED' ELSE status END)
        FROM defense_actions WHERE coalesce(applied_at, agent_ack_at) IS NOT NULL
          AND status IN ('APPLIED','REVERTED','FAILED','SIMULATED','SKIPPED')
        UNION ALL
        SELECT gen_random_uuid(), NULL, a.node_id, r.executed_at, 'defense_action_reverted',
               json_build_object('id', a.id, 'action_type', a.action_type, 'target_ip', a.target_ip,
                                 'status', 'REVERTED')
        FROM recovery_actions r JOIN defense_actions a ON a.id = r.defense_action_id
        WHERE r.status = 'SUCCESS'
    """)
    op.create_index("ix_activity_project_time", "project_activity", ["project_id", "occurred_at"])
    op.create_index("ix_activity_node_time", "project_activity", ["node_id", "occurred_at"])


def downgrade() -> None:
    op.drop_table("project_activity")
