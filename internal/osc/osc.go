package osc

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"sync/atomic"
)

// ParseFailures counts messages that could not be decoded. Silently
// dropping them hid the fact that a single bad element was taking its whole
// bundle with it.
var ParseFailures atomic.Int64

// Minimal OSC 1.0 codec. TotalMix only ever uses int32, float32 and string
// arguments, and sends bundles for grouped updates, so that is all this
// handles.

type oscMessage struct {
	Address string
	Args    []interface{}
}

func Marshal(address string, args ...interface{}) ([]byte, error) {
	if !strings.HasPrefix(address, "/") {
		return nil, fmt.Errorf("OSC address must start with /")
	}
	var buf bytes.Buffer
	writeOSCString(&buf, address)
	var tags strings.Builder
	tags.WriteByte(',')
	for _, arg := range args {
		if !Finite(arg) {
			return nil, fmt.Errorf("%s: %v is not a number the device can take", address, arg)
		}
		switch arg.(type) {
		case int, int32, int64:
			tags.WriteByte('i')
		case float32, float64:
			tags.WriteByte('f')
		case string:
			tags.WriteByte('s')
		case bool:
			tags.WriteByte('i')
		default:
			return nil, fmt.Errorf("unsupported OSC arg %T", arg)
		}
	}
	writeOSCString(&buf, tags.String())
	for _, arg := range args {
		switch v := arg.(type) {
		case int:
			_ = binary.Write(&buf, binary.BigEndian, int32(v))
		case int32:
			_ = binary.Write(&buf, binary.BigEndian, v)
		case int64:
			_ = binary.Write(&buf, binary.BigEndian, int32(v))
		case float32:
			_ = binary.Write(&buf, binary.BigEndian, math.Float32bits(v))
		case float64:
			_ = binary.Write(&buf, binary.BigEndian, math.Float32bits(float32(v)))
		case string:
			writeOSCString(&buf, v)
		case bool:
			_ = binary.Write(&buf, binary.BigEndian, BoolInt(v))
		}
	}
	return buf.Bytes(), nil
}

// Finite is false for NaN and infinity. JSON cannot hold either, so one
// of them in the mirror would stop its whole topic reaching the console.
func Finite(arg interface{}) bool {
	var v float64
	switch n := arg.(type) {
	case float32:
		v = float64(n)
	case float64:
		v = n
	}
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func writeOSCString(buf *bytes.Buffer, value string) {
	buf.WriteString(value)
	buf.WriteByte(0)
	for buf.Len()%4 != 0 {
		buf.WriteByte(0)
	}
}

func Parse(data []byte) (string, []interface{}, error) {
	address, offset, err := readOSCString(data, 0)
	if err != nil {
		return "", nil, err
	}
	tags, offset, err := readOSCString(data, offset)
	if err != nil {
		return "", nil, err
	}
	if !strings.HasPrefix(tags, ",") {
		return "", nil, fmt.Errorf("invalid OSC tags")
	}
	args := []interface{}{}
	for _, tag := range tags[1:] {
		switch tag {
		case 'i':
			if offset+4 > len(data) {
				return "", nil, fmt.Errorf("truncated OSC argument")
			}
			args = append(args, int32(binary.BigEndian.Uint32(data[offset:offset+4])))
			offset += 4
		case 'f':
			if offset+4 > len(data) {
				return "", nil, fmt.Errorf("truncated OSC argument")
			}
			args = append(args, math.Float32frombits(binary.BigEndian.Uint32(data[offset:offset+4])))
			offset += 4
		case 's':
			value, next, err := readOSCString(data, offset)
			if err != nil {
				return "", nil, err
			}
			args = append(args, value)
			offset = next
		case 'T':
			args = append(args, true)
		case 'F':
			args = append(args, false)
		case 'N', 'I':
			// Null and infinitum carry no payload.
		case 'b':
			// Blob: a length then that many bytes, padded to four. Device
			// names and other text can arrive this way.
			if offset+4 > len(data) {
				return "", nil, fmt.Errorf("truncated OSC blob")
			}
			size := int(binary.BigEndian.Uint32(data[offset : offset+4]))
			offset += 4
			if size < 0 || offset+size > len(data) {
				return "", nil, fmt.Errorf("invalid OSC blob length")
			}
			args = append(args, string(data[offset:offset+size]))
			offset += size
			for offset%4 != 0 {
				offset++
			}
		case 'h', 't':
			if offset+8 > len(data) {
				return "", nil, fmt.Errorf("truncated OSC 64 bit argument")
			}
			args = append(args, int64(binary.BigEndian.Uint64(data[offset:offset+8])))
			offset += 8
		case 'd':
			if offset+8 > len(data) {
				return "", nil, fmt.Errorf("truncated OSC double")
			}
			args = append(args, math.Float64frombits(binary.BigEndian.Uint64(data[offset:offset+8])))
			offset += 8
		case 'c', 'r', 'm':
			// Char, colour and MIDI are all four bytes.
			if offset+4 > len(data) {
				return "", nil, fmt.Errorf("truncated OSC 32 bit argument")
			}
			args = append(args, int32(binary.BigEndian.Uint32(data[offset:offset+4])))
			offset += 4
		default:
			// An unknown tag has an unknown width, so the rest of this
			// message cannot be read - but what was decoded so far is still
			// good, and the message must not take its bundle down with it.
			return address, args, nil
		}
	}
	for _, arg := range args {
		if !Finite(arg) {
			return "", nil, fmt.Errorf("%s carries %v", address, arg)
		}
	}
	return address, args, nil
}

func ParsePacket(data []byte) ([]oscMessage, error) {
	if bytes.HasPrefix(data, []byte("#bundle\x00")) {
		if len(data) < 16 {
			return nil, fmt.Errorf("truncated OSC bundle")
		}
		var messages []oscMessage
		offset := 16
		for offset < len(data) {
			if offset+4 > len(data) {
				return nil, fmt.Errorf("truncated OSC bundle element size")
			}
			size := int(binary.BigEndian.Uint32(data[offset : offset+4]))
			offset += 4
			if size <= 0 || offset+size > len(data) {
				return nil, fmt.Errorf("invalid OSC bundle element size")
			}
			// Skip an element that will not parse rather than discarding the
			// bundle. TotalMix sends its whole state dump as bundles, so one
			// unreadable message used to throw away everything beside it.
			if nested, err := ParsePacket(data[offset : offset+size]); err == nil {
				messages = append(messages, nested...)
			} else {
				ParseFailures.Add(1)
			}
			offset += size
		}
		return messages, nil
	}
	address, args, err := Parse(data)
	if err != nil {
		return nil, err
	}
	return []oscMessage{{Address: address, Args: args}}, nil
}

func readOSCString(data []byte, offset int) (string, int, error) {
	if offset >= len(data) {
		return "", 0, fmt.Errorf("missing OSC string")
	}
	end := offset
	for end < len(data) && data[end] != 0 {
		end++
	}
	if end == len(data) {
		return "", 0, fmt.Errorf("unterminated OSC string")
	}
	next := end + 1
	for next%4 != 0 {
		next++
	}
	return string(data[offset:end]), next, nil
}

// firstOSCFloat coerces the leading argument to a float. TotalMix reports some
// values as display strings ("-12.1 dB", and "-1,5 dB" in locales that use a
// decimal comma), so those are parsed too.
func FirstFloat(args []interface{}) (float32, bool) {
	if len(args) == 0 {
		return 0, false
	}
	switch v := args[0].(type) {
	case float32:
		return v, true
	case int32:
		return float32(v), true
	case int:
		return float32(v), true
	case bool:
		return float32(BoolInt(v)), true
	case string:
		return parseOSCNumericString(v)
	default:
		return 0, false
	}
}

func parseOSCNumericString(value string) (float32, bool) {
	fields := strings.Fields(strings.TrimSpace(value))
	if len(fields) == 0 {
		return 0, false
	}
	// "-oo dB" is TotalMix's way of saying silence.
	if strings.HasPrefix(fields[0], "-oo") || strings.HasPrefix(fields[0], "-∞") {
		return BottomDB, true
	}
	number, err := strconv.ParseFloat(strings.ReplaceAll(fields[0], ",", "."), 32)
	if err != nil {
		return 0, false
	}
	return float32(number), true
}

func normalizeOSCArgs(args []interface{}) []interface{} {
	out := make([]interface{}, 0, len(args))
	for _, arg := range args {
		switch v := arg.(type) {
		case float64:
			out = append(out, float32(v))
		case map[string]interface{}:
			kind, _ := v["type"].(string)
			value := v["value"]
			switch strings.ToLower(kind) {
			case "int", "integer", "i":
				if number, ok := value.(float64); ok {
					out = append(out, int32(number))
					continue
				}
			case "float", "f":
				if number, ok := value.(float64); ok {
					out = append(out, float32(number))
					continue
				}
			case "string", "s":
				if text, ok := value.(string); ok {
					out = append(out, text)
					continue
				}
			case "bool", "boolean":
				if flag, ok := value.(bool); ok {
					out = append(out, BoolInt(flag))
					continue
				}
			}
			out = append(out, arg)
		default:
			out = append(out, v)
		}
	}
	return out
}

func BoolInt(value bool) int32 {
	if value {
		return 1
	}
	return 0
}

func JSONArgs(raw json.RawMessage) ([]interface{}, error) {
	var args []interface{}
	if len(raw) == 0 {
		return nil, nil
	}
	if err := json.Unmarshal(raw, &args); err != nil {
		return nil, err
	}
	return normalizeOSCArgs(args), nil
}

// BottomDB is where TotalMix's faders end. Its texts say minus infinity there.
const BottomDB = float32(-65)
