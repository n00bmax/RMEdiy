package main

import (
	"embed"

	"github.com/n00bmax/RMEdiy/internal/console"
)

// The console's page, scripts, styles and pictures.
//
//go:embed web_static/*
var webAssets embed.FS

func init() { console.Files = webAssets }
