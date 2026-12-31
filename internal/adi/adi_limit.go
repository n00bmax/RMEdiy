package adi

import "github.com/n00bmax/RMEdiy/internal/config"

// limitADI applies the limit to the ADI-2's volumes, in wire units.
func Limit(address, index, raw int) int {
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
