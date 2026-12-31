package rmenet

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/converters"
	"github.com/n00bmax/RMEdiy/internal/hub"
)

const (
	pollEvery = 5 * time.Second
	// A unit that does not answer is asked less often.
	retryEvery = 20 * time.Second
	quietAfter = 3 * pollEvery
)

// Unit is one converter and what it last said.
type Unit struct {
	host string

	mu       sync.Mutex
	schema   tree
	values   tree
	answered time.Time
	trouble  string
}

// Info is a unit as the page gets it.
type Info struct {
	ID       string                 `json:"id"`
	Host     string                 `json:"host"`
	Name     string                 `json:"name"`
	Model    string                 `json:"model"`
	Online   bool                   `json:"online"`
	Trouble  string                 `json:"trouble,omitempty"`
	Answered *time.Time             `json:"answered,omitempty"`
	Report   *converters.MADIReport `json:"report,omitempty"`
	Settings []Setting              `json:"settings"`
}

var units struct {
	sync.Mutex
	list []*Unit
}

// Start reads the units in the settings until ctx ends.
func Start(ctx context.Context) {
	list := []*Unit{}
	for _, address := range config.Current().Network.Units {
		host, err := config.DeviceAddress(address)
		if err != nil {
			log.Printf("network.units: %v", err)
			continue
		}
		u := &Unit{host: host}
		list = append(list, u)
		go u.run(ctx)
	}
	units.Lock()
	units.list = list
	units.Unlock()
}

// List gives every unit in the settings, answering or not.
func List() []Info {
	units.Lock()
	defer units.Unlock()
	out := make([]Info, 0, len(units.list))
	for _, u := range units.list {
		out = append(out, u.info(time.Now()))
	}
	return out
}

func find(id string) *Unit {
	units.Lock()
	defer units.Unlock()
	for _, u := range units.list {
		if u.id() == id {
			return u
		}
	}
	return nil
}

func (u *Unit) id() string { return "net-" + strings.NewReplacer(".", "-", ":", "-").Replace(u.host) }

func (u *Unit) run(ctx context.Context) {
	for {
		wait := pollEvery
		if err := u.poll(ctx); err != nil {
			wait = retryEvery
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// poll asks for everything the unit has. What it has is asked again after a silence, since
// a firmware update can change it.
func (u *Unit) poll(ctx context.Context) error {
	u.mu.Lock()
	schema := u.schema
	u.mu.Unlock()
	var got tree
	var err error
	if schema == nil {
		schema, err = schemaOf(ctx, u.host)
	}
	if err == nil {
		got, err = call(ctx, u.host, schema)
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if err != nil {
		if u.trouble == "" {
			log.Printf("%s does not answer: %v", u.host, err)
			hub.Invalidate(hub.Network)
		}
		u.trouble, u.schema = err.Error(), nil
		return err
	}
	if u.trouble != "" || !same(u.values, got) {
		hub.Invalidate(hub.Network)
	}
	u.schema, u.values, u.answered, u.trouble = schema, got, time.Now(), ""
	return nil
}

func (u *Unit) info(now time.Time) Info {
	u.mu.Lock()
	defer u.mu.Unlock()
	i := Info{ID: u.id(), Host: u.host, Name: u.host, Settings: []Setting{}, Trouble: u.trouble}
	if u.values == nil {
		return i
	}
	at0 := u.answered
	i.Answered = &at0
	i.Online = u.trouble == "" && now.Sub(u.answered) < quietAfter
	i.Model = text(at(u.values, "device", "model_name"))
	if i.Model != "" {
		i.Name = i.Model
	}
	i.Report, i.Settings = reportOf(u.values), settingsOf(u.values)
	return i
}

// Set changes one of the offered settings and gives what the unit made of it.
func (u *Unit) Set(ctx context.Context, path string, value interface{}) error {
	u.mu.Lock()
	var found *Setting
	for _, s := range settingsOf(u.values) {
		if s.Path == path {
			found = &s
			break
		}
	}
	online := u.trouble == ""
	u.mu.Unlock()
	if found == nil {
		return fmt.Errorf("%s has not reported a setting %q", u.host, path)
	}
	if !online {
		return fmt.Errorf("%s does not answer", u.host)
	}
	if err := found.check(value); err != nil {
		return err
	}
	got, err := call(ctx, u.host, nested(strings.Split(path, "/"), value))
	if err != nil {
		return err
	}
	if said := at(got, strings.Split(path, "/")...); said != nil && !same(said, value) {
		return fmt.Errorf("the unit kept %v", said)
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	merge(u.values, nested(strings.Split(path, "/"), value))
	hub.Invalidate(hub.Network)
	return nil
}

func same(a, b interface{}) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}
