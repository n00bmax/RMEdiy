// Command asiometers checks the installed RME MADIface driver's optional
// ASIO meter capabilities. Run on Windows x64 with go run ./tools/asiometers.
// Never creates audio buffers, starts a stream or changes the mixer.
package main

import (
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// Windows x64 IASIO inherits IUnknown. The ASIO registration uses the
// driver's class ID as the interface ID too. Only call documented methods.
type driver struct{ methods *[23]uintptr }

const (
	release         = 2
	initDriver      = 3
	getDriverName   = 4
	getErrorMessage = 6
	getChannels     = 9
	getChannelInfo  = 18
	future          = 22

	// ASIOFuture success is distinct from ASE_OK (zero).
	success        = 0x3f4847a0
	getInputMeter  = 6
	getOutputMeter = 8
	canInputMeter  = 14
	canOutputMeter = 16
	getIOFormat    = 0x23111983
)

// ASIO uses 32-bit longs even on 64-bit Windows.
type channelInfo struct {
	channel, input, active, group, sampleType int32
	name                                      [32]byte
}

type channelControls struct {
	channel, input, gain, meter int32
	reserved                    [32]byte
}

func result(code int32) string {
	switch code {
	case success:
		return "ASE_SUCCESS"
	case 0:
		return "ASE_OK (no capability confirmed)"
	case -1000:
		return "ASE_NotPresent"
	case -999:
		return "ASE_HWMalfunction"
	case -998:
		return "ASE_InvalidParameter"
	case -997:
		return "ASE_InvalidMode"
	default:
		return "unclassified"
	}
}

func probe() error {
	key, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\ASIO\ASIO MADIface USB`, registry.QUERY_VALUE)
	if err != nil {
		return fmt.Errorf("MADIface ASIO registration: %w", err)
	}
	defer key.Close()
	id, _, err := key.GetStringValue("CLSID")
	if err != nil {
		return err
	}
	clsid, err := windows.GUIDFromString(id)
	if err != nil {
		return err
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	// S_FALSE means the thread already has a compatible COM apartment.
	if err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED); err != nil && err != syscall.Errno(1) {
		return fmt.Errorf("CoInitializeEx: %w", err)
	}
	defer windows.CoUninitialize()
	create := windows.NewLazySystemDLL("ole32.dll").NewProc("CoCreateInstance")
	var d *driver
	hr, _, _ := create.Call(uintptr(unsafe.Pointer(&clsid)), 0, windows.CLSCTX_INPROC_SERVER, uintptr(unsafe.Pointer(&clsid)), uintptr(unsafe.Pointer(&d)))
	if int32(hr) < 0 || d == nil {
		return fmt.Errorf("CoCreateInstance: 0x%08x", uint32(hr))
	}
	self := uintptr(unsafe.Pointer(d))
	defer syscall.SyscallN(d.methods[release], self)
	ok, _, _ := syscall.SyscallN(d.methods[initDriver], self, 0)
	var buf [256]byte
	if int32(ok) == 0 {
		syscall.SyscallN(d.methods[getErrorMessage], self, uintptr(unsafe.Pointer(&buf)))
		return fmt.Errorf("ASIO initialization failed: %s", windows.ByteSliceToString(buf[:]))
	}
	syscall.SyscallN(d.methods[getDriverName], self, uintptr(unsafe.Pointer(&buf)))
	var inputs, outputs int32
	rc, _, _ := syscall.SyscallN(d.methods[getChannels], self, uintptr(unsafe.Pointer(&inputs)), uintptr(unsafe.Pointer(&outputs)))
	if int32(rc) != 0 {
		return fmt.Errorf("getChannels returned %d", int32(rc))
	}
	fmt.Printf("%s: %d ASIO inputs, %d ASIO outputs\n", windows.ByteSliceToString(buf[:]), inputs, outputs)
	// A positive control on the same ASIOFuture method. ASIOIoFormat
	// consists of the format code and enough reserved bytes to total 512.
	var format [128]int32
	format[0] = -1
	control, _, _ := syscall.SyscallN(d.methods[future], self, getIOFormat, uintptr(unsafe.Pointer(&format)))
	fmt.Printf("kAsioGetIoFormat       %d (%s), format %d\n", int32(control), result(int32(control)), format[0])
	for _, q := range []struct {
		side         string
		input, count int32
		can, get     uintptr
	}{
		{"Input", 1, inputs, canInputMeter, getInputMeter},
		{"Output", 0, outputs, canOutputMeter, getOutputMeter},
	} {
		value, _, _ := syscall.SyscallN(d.methods[future], self, q.can, 0)
		fmt.Printf("kAsioCan%sMeter %d (%s)\n", q.side, int32(value), result(int32(value)))
		if q.count <= 0 {
			continue
		}
		// Test the separate, documented getter on channel zero. Some
		// drivers omit capability flags. Never interpret an error as silence.
		info := channelInfo{input: q.input}
		rc, _, _ := syscall.SyscallN(d.methods[getChannelInfo], self, uintptr(unsafe.Pointer(&info)))
		if int32(rc) != 0 {
			return fmt.Errorf("getChannelInfo(%s 0) returned %d", q.side, int32(rc))
		}
		m := channelControls{input: q.input, meter: -1}
		read, _, _ := syscall.SyscallN(d.methods[future], self, q.get, uintptr(unsafe.Pointer(&m)))
		fmt.Printf("kAsioGet%sMeter [%s] %d (%s)", q.side, windows.ByteSliceToString(info.name[:]), int32(read), result(int32(read)))
		if int32(read) == success && m.meter >= 0 {
			fmt.Printf(", raw meter %d", m.meter)
		}
		fmt.Println()
	}
	return nil
}

func main() {
	if err := probe(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
