"""Alembic environment configuration for async migrations."""

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from sentinelx_controller.config import ControllerSettings
from sentinelx_controller.infrastructure.database.base import Base
from sentinelx_controller.infrastructure.realtime.activity import Activity  # noqa: F401
# Import models so metadata registers the schemas
from sentinelx_controller.modules.defense.models import DefenseActionModel  # noqa: F401
from sentinelx_controller.modules.detection.models import (  # noqa: F401
    DetectionEventModel,
)
from sentinelx_controller.modules.incidents.models import IncidentModel  # noqa: F401
from sentinelx_controller.modules.nodes.models import NodeModel  # noqa: F401
from sentinelx_controller.modules.policy.models import (  # noqa: F401
    DefensePolicyModel,
    IPWhitelistModel,
)
from sentinelx_controller.modules.projects.models import ProjectModel  # noqa: F401
from sentinelx_controller.modules.recovery.models import RecoveryActionModel  # noqa: F401
from sentinelx_controller.modules.telemetry.models import (  # noqa: F401
    TelemetryMetricSampleModel,
)
from sentinelx_controller.modules.telemetry.network_models import NetworkWindowModel  # noqa: F401

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def get_database_url() -> str:
    """Get database URL from SentinelX settings."""
    settings = ControllerSettings.load()
    return settings.database.url


def run_migrations_offline() -> None:
    """Run migrations in offline mode without an active DB connection."""
    url = get_database_url()
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    """Execute migration run against a synchronous connection object."""
    context.configure(connection=connection, target_metadata=target_metadata)

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """Run migrations in online mode with an async connection."""
    configuration = config.get_section(config.config_ini_section, {})
    configuration["sqlalchemy.url"] = get_database_url()

    connectable = async_engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    """Run migrations in online mode."""
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
