"""Keep a dashboard label separate from the Agent hostname and routing address."""

import sqlalchemy as sa
from alembic import op

revision = "0014_node_display_name"
down_revision = "0013_project_activity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("nodes", sa.Column("display_name", sa.String(60), nullable=True))


def downgrade() -> None:
    op.drop_column("nodes", "display_name")
