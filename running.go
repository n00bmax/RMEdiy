package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/term"
)

// alreadyRunning is the address of another RMEdiy on this computer, or empty. Two of them
// ask the same MIDI ports, their messages mix, and units seem to stop answering.
var alreadyRunning string

// rmediyAt tells whether an RMEdiy answers at an address. The call it uses is open in
// every auth mode, so no key is needed.
func rmediyAt(address string) bool {
	client := http.Client{Timeout: 700 * time.Millisecond}
	reply, err := client.Get(address + "/api/auth/me")
	if err != nil {
		return false
	}
	defer reply.Body.Close()
	var me struct {
		Mode     string           `json:"mode"`
		Identity *json.RawMessage `json:"identity"`
	}
	return json.NewDecoder(reply.Body).Decode(&me) == nil && me.Mode != "" && me.Identity != nil
}

// besideAnother is all a second RMEdiy does: it shows the first one in the terminal, and
// opens no device. Without a terminal there is nothing left for it to do.
func besideAnother() error {
	if *headless {
		return fmt.Errorf("RMEdiy is already running at %s, and two would disturb each other on the MIDI ports: stop that one first", alreadyRunning)
	}
	return term.Run(term.Options{Address: alreadyRunning, Key: config.Current().Rmediator.APIKey})
}
