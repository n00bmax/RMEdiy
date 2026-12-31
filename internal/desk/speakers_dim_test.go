package desk

import (
	"testing"
)

// TotalMix moves the members of a fader group together, so trims or a dim that need
// them to move apart cannot end where it should.
func TestTrimsOrADimAreRefusedWhenAGroupWouldPullItApart(t *testing.T) {
	u := speakerRig(t, false)
	u.act(`{"select":true,"set":"c"}`, 200)
	for address, v := range map[string]float32{
		"/fadergroup/1": 1, "/output/0/groupflags": 1 << 12, "/output/3/groupflags": 1 << 12} {
		u.s.TestFeed(address, []interface{}{v})
	}
	u.act(`{"trims":true,"confirm":true}`, 409) // C is not on its trims: its outputs move apart
	u.want("/output/0/volume", -30)
	u.act(`{"dim":true}`, 200) // both by 20
	u.want("/output/0/volume", -50)
	u.want("/output/3/volume", -40)
	u.act(`{"dim":false}`, 200)
	u.s.TestFeed("/output/3/volume", []interface{}{float32(-60)}) // 5 dB from its bottom
	u.act(`{"dim":true}`, 409)
	if speakerDims[u.s.ID()] != nil {
		t.Error("a dim that was refused counts as on")
	}
	u.s.TestFeed("/fadergroup/1", []interface{}{float32(0)})
	u.act(`{"dim":true}`, 200)
}
