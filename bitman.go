package main

import (
	"k8s.io/klog/v2"
)

func parseStatus(parameterBytes []byte) map[int]map[int]int {
	parsedValues := make(map[int]map[int]int)

	// Parse each set of 3 bytes
	for i := 0; i < len(parameterBytes)-2; i += 3 {
		address, index, value := parseParameterBytes(parameterBytes[i : i+3])
		if index == 0 {
			klog.Info("0", address, index, value)

			continue
		}
		_, exists := parsedValues[address]
		if !exists {
			parsedValues[address] = make(map[int]int)
		}
		switch address {
		case 0, 3, 6, 9:
			klog.V(3).Info(address, index, value)
			address1, index1, value1 := parseChannelBytes(parameterBytes[i : i+3])
			klog.V(3).Info(address, index, value)
			parsedValues[address1][index1] = value1
		case 12:
			parsedValues[address][index] = value
		case 1, 2, 4, 5, 7, 8, 10, 11, 13, 14:
			klog.V(3).Info(address, index, value)
			address1, index1, value1 := parseEQBytes(parameterBytes[i : i+3])
			klog.V(3).Info(address, index, value)
			parsedValues[address1][index1] = value1
		}

	}
	klog.V(3).Info(parsedValues)
	return parsedValues
}
func parseParameterBytes(parameterBytes []byte) (address, index, value int) {
	if len(parameterBytes) != 3 {
		// Ensure the input has exactly three bytes
		return -1, -1, -1
	}

	// Extracting values from the bytes
	address = int((parameterBytes[0] >> 3) & 0x0F)
	index = int(((parameterBytes[0] & 0x07) << 3) | ((parameterBytes[1] >> 4) & 0x07))

	// Combine upper bits and lower 7 bits for parameter value
	upperBits := int(parameterBytes[1] & 0x0F)
	lowerBits := int(parameterBytes[2] & 0x7F)
	value = (upperBits << 7) | lowerBits

	return address, index, value
}

func generateChannelCommand(channelAddress, parameterIndex, parameterValue int) []byte {
	if channelAddress < 0 || channelAddress > 15 || parameterIndex < 0 || parameterIndex > 31 || parameterValue < -2048 || parameterValue > 2047 {
		return nil
	}
	byte1 := byte((channelAddress << 3) | (parameterIndex >> 2))
	klog.V(3).Infof("%#v", byte1)

	byte2 := byte(((parameterIndex & 0x03) << 5) | ((parameterValue >> 7) & 0x1F))
	klog.V(3).Infof("%#v", byte2)

	byte3 := byte(parameterValue & 0x7F)
	klog.V(3).Infof("%#v", byte3)

	return []byte{byte1, byte2, byte3}
}

func generateDeviceCommand(parameterIndex, parameterValue int) []byte {
	address := 12 << 3
	klog.V(3).Infof("%#v", address)

	upperBits := ((parameterIndex >> 3) & 0x7)
	klog.V(3).Infof("%#v", upperBits)

	// Combining bits to form Byte 1
	byte1 := byte(address | upperBits)
	klog.V(3).Infof("%#v", byte1)

	// Byte 2: Lower 3 bits of Parameter Index and Upper 4 bits of Parameter Value
	// Note: upper bits are the high bits of an 11-bit value (shift by 7)
	byte2 := byte(((parameterIndex & 0x7) << 4) | ((parameterValue >> 7) & 0xF))
	klog.V(3).Infof("%#v", byte2)

	// Byte 3: Lower 7 bits of Parameter Value
	byte3 := byte(parameterValue & 0x7F)
	klog.V(3).Infof("%#v", byte3)

	return []byte{byte1, byte2, byte3}
}
func parseChannelBytes(data []byte) (channelAddress, parameterIndex, parameterValue int) {
	if len(data) != 3 {
		return 0, 0, 0
	}
	// Parsing Byte 1
	channelAddress = int((data[0] >> 3) & 0x0F)
	parameterIndex = int(((data[0] & 0x07) << 2) | ((data[1] >> 5) & 0x03))

	parameterValue = int(((int(data[1]) & 0x1F) << 7) | int(data[2]))

	if parameterValue > 2047 {
		parameterValue -= 4096
	}

	return channelAddress, parameterIndex, parameterValue
}

// eqFrequencyIndices are the parameter indices on an EQ address that carry a
// frequency, from the RME MIDI table: the five band frequencies plus the bass
// and treble shelf frequencies.
//
// They matter because bit 4 of byte 2 means two different things. For a
// frequency it is a "multiply by ten" flag, which is how an 11 bit field
// reaches 20470 Hz. For everything else it is simply the value's top bit.
var eqFrequencyIndices = map[int]bool{
	5:  true, // Band 1 Freq
	8:  true, // Band 2 Freq
	11: true, // Band 3 Freq
	14: true, // Band 4 Freq
	18: true, // Band 5 Freq
	22: true, // Bass Freq
	25: true, // Treble Freq
}

const eqFactorTenFlag = 0x10

// parseEQBytes decodes one EQ parameter.
//
// An earlier version kept only four bits of the value byte and tested the
// wrong flag bit, so anything wider than a nibble came back mangled: a 1 kHz
// band frequency read as 13, which is what made the EQ page nonsense.
func parseEQBytes(data []byte) (channelAddress, parameterIndex, parameterValue int) {
	if len(data) != 3 {
		return 0, 0, 0
	}
	channelAddress = int((data[0] >> 3) & 0x0F)
	parameterIndex = int(((data[0] & 0x07) << 2) | ((data[1] >> 5) & 0x03))

	if !eqFrequencyIndices[parameterIndex] {
		// Not a frequency, so bit 4 belongs to the value.
		return parseChannelBytes(data)
	}

	parameterValue = int(((int(data[1]) & 0x0F) << 7) | int(data[2]&0x7F))
	if data[1]&eqFactorTenFlag != 0 {
		parameterValue *= 10
	}
	return channelAddress, parameterIndex, parameterValue
}

// generateEQCommand encodes one EQ parameter. Frequencies above the 11 bit
// range are sent as tenths with the factor-of-ten flag set, which is the only
// way to express anything above 2047 Hz.
func generateEQCommand(channelAddress, parameterIndex, parameterValue int) []byte {
	if !eqFrequencyIndices[parameterIndex] {
		return generateChannelCommand(channelAddress, parameterIndex, parameterValue)
	}
	if channelAddress < 0 || channelAddress > 15 || parameterIndex < 0 || parameterIndex > 31 {
		return nil
	}
	if parameterValue < 0 {
		return nil
	}

	flag := 0
	value := parameterValue
	if value > 2047 {
		// Round to the nearest 10 Hz; the device has no finer step up here.
		value = (value + 5) / 10
		flag = eqFactorTenFlag
	}
	if value > 2047 {
		return nil
	}

	byte1 := byte((channelAddress << 3) | (parameterIndex >> 2))
	byte2 := byte(((parameterIndex & 0x03) << 5) | flag | ((value >> 7) & 0x0F))
	byte3 := byte(value & 0x7F)
	return []byte{byte1, byte2, byte3}
}

// isEQAddress reports whether an address carries EQ parameters rather than
// channel or device parameters.
func isEQAddress(address int) bool {
	switch address {
	case 1, 2, 4, 5, 7, 8, 10, 11, 13, 14:
		return true
	default:
		return false
	}
}
