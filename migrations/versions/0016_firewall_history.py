"""Remove completed firewall entries from history without losing execution evidence."""

import sqlalchemy as sa
from alembic import op

revision = "0016_firewall_history"
down_revision = "0015_agent_discovery"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("defense_actions", sa.Column("history_removed_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    op.drop_column("defense_actions", "history_removed_at")
