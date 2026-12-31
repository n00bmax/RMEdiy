package main

import (
	"strings"

	"github.com/n00bmax/RMEdiy/internal/config"
	"k8s.io/klog/v2"
)

// limitOutput is the level an output may have when db is asked for.
func limitOutput(db float32) float32 {
	limit := config.Current().Limits
	if !limit.Enabled || float64(db) <= limit.OutputsDB {
		return db
	}
	return float32(limit.OutputsDB)
}

// limitOSC applies the limit to an output's own volume address.
func limitOSC(address string, args []interface{}) []interface{} {
	parts := strings.Split(address, "/")
	if len(parts) != 4 || parts[1] != "output" || len(args) != 1 {
		return args
	}
	var asked float32
	switch v := args[0].(type) {
	case float32:
		asked = v
	case int32:
		asked = float32(v)
	default:
		return args
	}
	switch parts[3] {
	case "volume":
		if db := limitOutput(asked); db != asked {
			klog.Infof("volume limit: %s held at %.1f dB, %.1f dB asked for", address, db, asked)
			return []interface{}{db}
		}
	case "faderlin":
		if db := faderLinToDB(asked); limitOutput(db) != db {
			return []interface{}{dbToFaderLin(limitOutput(db))}
		}
	}
	return args
}

// limitADI applies the limit to the ADI-2's volumes, in wire units.
func limitADI(address, index, raw int) int {
	limit := config.Current().Limits
	if !limit.Enabled {
		return raw
	}
	meta, ok := LookupParam(address, index)
	if !ok || meta.Name != "Volume" || meta.Display(raw) <= limit.ADIDB {
		return raw
	}
	return meta.Raw(limit.ADIDB)
}
