# Packages for other programs

These can be imported by any Go project. They need nothing else from RMEdiy.

```sh
go get github.com/n00bmax/RMEdiy/pkg/osc
```

| Package | What it does |
| --- | --- |
| [`osc`](osc) | reads and writes the OSC messages of TotalMix FX |
| [`converters`](converters) | says what the settings of RME's MADI converters mean |
| [`measure`](measure) | spectrum, loudness, true peak, phase and balance from samples |
| [`tmremote`](tmremote) | reads RMS and peak levels from TotalMix's Network Remote, and sets Trim. The protocol is not documented by RME. |
| [`adi/model`](adi/model) | the names of the ADI-2 models |

RMEdiy is below version 1, so names in here can still change between releases. Everything
under `internal/` belongs to the program itself and cannot be imported.
