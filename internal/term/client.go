package term

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// client changes things, by the same REST calls the console makes.
type client struct {
	base, key string
	http      http.Client
}

func newClient(socket, key string) *client {
	u, err := url.Parse(socket)
	if err != nil {
		return &client{}
	}
	u.Scheme = map[string]string{"ws": "http", "wss": "https"}[u.Scheme]
	u.Path, u.RawQuery = "", ""
	return &client{base: u.String(), key: key, http: http.Client{Timeout: 8 * time.Second}}
}

func (c *client) call(method, path string, body, into interface{}) error {
	var sent io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		sent = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, c.base+path, sent)
	if err != nil {
		return err
	}
	if c.key != "" {
		req.Header.Set("X-RMEdiy-Key", c.key)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		var said struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&said)
		if res.StatusCode == http.StatusUnauthorized && c.key == "" {
			return fmt.Errorf("changes need a key: set RMEDIY_KEY")
		}
		if said.Error == "" {
			said.Error = res.Status
		}
		return fmt.Errorf("%s", strings.TrimSpace(said.Error))
	}
	if into == nil {
		return nil
	}
	return json.NewDecoder(res.Body).Decode(into)
}

type setting struct {
	Address int      `json:"address"`
	Index   int      `json:"index"`
	Name    string   `json:"name"`
	Kind    string   `json:"kind"`
	Group   string   `json:"group"`
	Min     float64  `json:"min"`
	Max     float64  `json:"max"`
	Step    float64  `json:"step"`
	Scale   float64  `json:"scale"`
	Offset  float64  `json:"offset"`
	Unit    string   `json:"unit"`
	Options []string `json:"options"`
}

func (s setting) id() string { return fmt.Sprintf("%d.%d", s.Address, s.Index) }

type adiModel struct {
	Sections []struct {
		Address int    `json:"address"`
		Name    string `json:"name"`
	} `json:"sections"`
	Params    map[string][]setting `json:"params"`
	Device    string               `json:"device"`
	Available bool                 `json:"available"`
}
