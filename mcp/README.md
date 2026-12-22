# MCP Server (scaffold)

This directory contains a minimal MCP-style server scaffold. The idea is to provide a simple JSON-over-HTTP API to query status and send commands.

Planned endpoints:
- `GET /status` - returns current device status
- `POST /command` - JSON body `{ "channel": <int>, "param": <int>, "value": <int> }` to send a command

This scaffold is a starting point — the preferred approach is to use the built-in MCP endpoints now available on the Go server:

- `GET /mcp/status` - returns current device status
- `POST /mcp/command` - JSON body `{ "channel": <int>, "param": <int>, "value": <int> }` to send a command

The Python server in this folder is an example only and can be removed; it was useful as a quick prototype but adds unnecessary proxying when the Go server can serve the same endpoints directly.
