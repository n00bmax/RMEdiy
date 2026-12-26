package main

// Parameter is one ADI-2 parameter in wire units. See adiParameters.
type Parameter struct {
	ParameterKey
	Min       int
	Max       int
	Default   int
	Increment int
	Options   []string
}
