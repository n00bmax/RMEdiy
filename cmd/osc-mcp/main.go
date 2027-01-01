// Command osc-mcp is an MCP server for one device that speaks OSC. An MCP client starts it and
// talks to it over standard input and output.
//
//	osc-mcp -send 127.0.0.1:7004 -listen :9004 -totalmix
package main

import (
	"context"
	"flag"
	"fmt"
	"os"

	"github.com/n00bmax/RMEdiy/pkg/osc"
	"github.com/n00bmax/RMEdiy/pkg/oscmcp"
)

func main() {
	send := flag.String("send", "127.0.0.1:7004", "where the device listens for OSC")
	listen := flag.String("listen", "127.0.0.1:9004", "where the device sends OSC to")
	totalmix := flag.Bool("totalmix", false, "the device is TotalMix FX in Global OSC mode")
	readOnly := flag.Bool("read-only", false, "only look, change nothing")
	any := flag.Bool("any-address", false, "allow addresses the device has not reported")
	flag.Parse()

	rules, ports := oscmcp.Rules{Instructions: "An OSC device. Look for addresses with osc_find before setting one."}, osc.LinkOptions{}
	if *totalmix {
		rules, ports = oscmcp.TotalMix(), oscmcp.TotalMixLink()
	}
	rules.ReadOnly, rules.Unreported = *readOnly, *any
	link, err := osc.Open(*send, *listen, ports)
	if err == nil {
		defer link.Close()
		err = oscmcp.Server("osc-mcp", link, rules).ServeStdio(context.Background(), os.Stdin, os.Stdout)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "osc-mcp:", err)
		os.Exit(1)
	}
}
