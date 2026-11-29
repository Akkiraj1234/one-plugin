# MarkDB Architecture

MarkDB's replacement architecture is proposed, not implemented. Its decisions are split so that database management, recovery, storage, and indexes can be reviewed independently.

## Current decision documents

- [ADR 0003: MarkDB Architecture and Database Management Strategy](../../adr/0003-markdb-architecture-and-persistence-strategy.md)
- [ADR 0004: FileStream Architecture and Chunk-Based Storage](../../adr/0004-FileStream-Architecture-and-Chunk-Based-Storage.md)
- [ADR 0005: MarkDB Write-Ahead Logging and Recovery Strategy](../../adr/0005-markdb-write-ahead-logging-and-recovery-strategy.md)
- [ADR 0006: MarkDB Index Management and Synchronization Strategy](../../adr/0006-markdb-index-management-and-synchronization-strategy.md)

For the current accepted plugin runtime boundary, see [Plugin Runtime Architecture](PLUGIN.md). For the historical implementation that these proposals replace, see [Legacy MarkDB Implementation](../legacy/legacy-markdb-implementation.md).
