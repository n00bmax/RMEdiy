package main

import (
	"embed"

	"github.com/n00bmax/RMEdiy/internal/console"
	"github.com/n00bmax/RMEdiy/internal/integrations"
	"github.com/n00bmax/RMEdiy/internal/mcp"
)

// The console's page, scripts, styles and pictures.
//
//go:embed web_static/*
var webAssets embed.FS

// What an assistant can look things up in: the guides, and RME's MIDI table for the ADI-2.
//
//go:embed README.md SETUP.md AGENTS.md docs/totalmix-remote.md docs/ufx-metering.md static/ods_sheets/*.csv
var guides embed.FS

// The Home Assistant integration, for the command in Setup that installs it.
//
//go:embed home_assistant_rmediy/*.py home_assistant_rmediy/*.json home_assistant_rmediy/*.yaml home_assistant_rmediy/translations/*.json
var homeAssistant embed.FS

func init() {
	integrations.HomeAssistant = homeAssistant
	console.Files = webAssets
	mcp.Guides = guides
	for _, r := range apiRoutes {
		mcp.Endpoints = append(mcp.Endpoints, mcp.Endpoint(r))
	}
}
