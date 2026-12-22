export function Name() { return "RME"; }
// export function VendorId() { return 0x0b05; }
// export function ProductId() { return 0x1872; }
// export function Version() { return "1.1.0"; }


export function Publisher() { return "n00bmax"; }
export function Type() { return "network"; }
export function Size() { return [1, 1]; }
export function DefaultPosition() { return [10, 100]; }
export function DefaultScale() { return 8.0 }
export function ControllableParameters() {
    return [
        { "property": "shutdownColor", "group": "lighting", "label": "Shutdown Color", "min": "0", "max": "360", "type": "color", "default": "009bde" },
        { "property": "LightingMode", "group": "lighting", "label": "Lighting Mode", "type": "combobox", "values": ["Canvas", "Forced"], "default": "Canvas" },
        { "property": "forcedColor", "group": "lighting", "label": "Forced Color", "min": "0", "max": "360", "type": "color", "default": "009bde" },
    ];
}

export function Initialize() {

}

var rmeColors = {
    "Green": [0, [0, 255, 0]],
    "Cyan": [1, [0, 255, 255]],
    "Amber": [2, [200, 191, 0]],
    "Monochrome": [3, [255, 255, 255]],
    "Red": [4, [255, 0, 0]],
    "Orange": [5, [255, 165, 0]],
    "MonochromeDark": [6, [-20, -20, -20]],
};

var vLedNames = ["Led 1"];
var vLedPositions = [[0, 0]];

export function LedNames() {

}

export function LedPositions() {

}

export function Render() {
    sendColors();
}

export function Shutdown() {

}
function hexToRgb(hex) {
    let result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    let colors = [];
    colors[0] = parseInt(result[1], 16);
    colors[1] = parseInt(result[2], 16);
    colors[2] = parseInt(result[3], 16);

    return colors;
}

export function Validate(endpoint) {
    return endpoint.interface === 0 && endpoint.usage === 0 && endpoint.usage_page === 0;
}

export function Image() {
    return "";
}

function sendColors(shutdown = false) {
    let packet = [];
    let iX = vLedPositions[0][0];
    let iY = vLedPositions[0][1];
    var col;

    if (shutdown) {
        col = hexToRgb(shutdownColor);
    } else if (LightingMode === "Forced") {
        col = hexToRgb(forcedColor);
    } else {
        col = device.color(iX, iY);
    }
    console.log(col)
    //   console.log(hexToRgb(color))
    console.log(rgbToClosestColor(col[0], col[1], col[2]))
    sendRequest()
}


function rgbToClosestColor(r, g, b) {
    const colors = {
        "Green": [0, 255, 0],
        "Cyan": [0, 255, 255],
        "Amber": [200, 191, 0],
        "Monochrome": [255, 255, 255],
        "Red": [255, 0, 0],
        "Orange": [255, 165, 0]
    };

    // Function to calculate Euclidean distance between two colors
    function colorDistance(color1, color2) {
        return Math.sqrt(
            Math.pow(color2[0] - color1[0], 2) +
            Math.pow(color2[1] - color1[1], 2) +
            Math.pow(color2[2] - color1[2], 2)
        );
    }

    // Convert colors to array format
    const colorValues = Object.values(rmeColors);

    // Perform K-means clustering
    let minDistance = Infinity;
    let closestColor = "Unknown";

    colorValues.forEach(color => {
        console.log(color[1])
        const distance = colorDistance([r, g, b], color[1]);
        if (distance < minDistance) {
            minDistance = distance;
            closestColor = Object.keys(rmeColors)[colorValues.indexOf(color)];
        }
    });

    return closestColor;
}


function sendRequest() {
    let output = {};
    XmlHttp.Get(`http://localhost:3333/metercolor/3`,
        (xhr) => {
            if (xhr.readyState === 4 && xhr.status === 200) {
                //device.log(xhr.responseText);

                const response = JSON.parse(xhr.response);
                output = response;
            }
        });

    return output;

}



class XmlHttp{
	static Get(url, callback, async = false){
		const xhr = new XMLHttpRequest();
		xhr.open("GET", url, async);

		xhr.setRequestHeader("Accept", "application/json");
		xhr.setRequestHeader("Content-Type", "application/json");

		xhr.onreadystatechange = callback.bind(null, xhr);

		xhr.send();
	}

	static Post(url, callback, data, async = false){
		const xhr = new XMLHttpRequest();
		xhr.open("POST", url, async);

		xhr.setRequestHeader("Accept", "application/json");
		xhr.setRequestHeader("Content-Type", "application/json");

		xhr.onreadystatechange = callback.bind(null, xhr);

		xhr.send(JSON.stringify(data));
	}

	static Put(url, callback, data, async = false){
		const xhr = new XMLHttpRequest();
		xhr.open("PUT", url, async);

		xhr.setRequestHeader("Accept", "application/json");
		xhr.setRequestHeader("Content-Type", "application/json");

		xhr.onreadystatechange = callback.bind(null, xhr);

		xhr.send(JSON.stringify(data));
	}
}

class IPCache{
	constructor(){
		this.cacheMap = new Map();
		this.persistanceId = "ipCache";
		this.persistanceKey = "cache";

		this.PopulateCacheFromStorage();
	}
	Add(key, value){
		service.log(`Adding ${key} to IP Cache...`);

		this.cacheMap.set(key, value);
		this.Persist();
	}

	Remove(key){
		this.cacheMap.delete(key);
		this.Persist();
	}
	Has(key){
		return this.cacheMap.has(key);
	}
	Get(key){
		return this.cacheMap.get(key);
	}
	Entries(){
		return this.cacheMap.entries();
	}

	PopulateCacheFromStorage(){
		service.log("Populating IP Cache from storage...");

		const storage = service.getSetting(this.persistanceId, this.persistanceKey);

		if(storage === undefined){
			service.log(`IP Cache is empty...`);

			return;
		}

		let mapValues;

		try{
			mapValues = JSON.parse(storage);
		}catch(e){
			service.log(e);
		}

		if(mapValues === undefined){
			service.log("Failed to load cache from storage! Cache is invalid!");

			return;
		}

		if(mapValues.length === 0){
			service.log(`IP Cache is empty...`);
		}

		this.cacheMap = new Map(mapValues);
	}

	Persist(){
		service.log("Saving IP Cache...");
		service.saveSetting(this.persistanceId, this.persistanceKey, JSON.stringify(Array.from(this.cacheMap.entries())));
	}

	DumpCache(){
		for(const [key, value] of this.cacheMap.entries()){
			service.log([key, value]);
		}
	}
}

class Semver{
	static isEqualTo(a, b){
		return this.compare(a, b) === 0;
	}
	static isGreaterThan(a, b){
		return this.compare(a, b) > 0;
	}
	static isLessThan(a, b){
		return this.compare(a, b) < 0;
	}
	static isGreaterThanOrEqual(a, b){
		return this.compare(a, b) >= 0;
	}
	static isLessThanOrEqual(a, b){
		return this.compare(a, b) <= 0;
	}

	static compare(a, b){
		const parsedA = a.split(".").map((x) => parseInt(x));
		const parsedB = b.split(".").map((x) => parseInt(x));

		return this.recursiveCompare(parsedA, parsedB);
	}

	static recursiveCompare(a, b){
		if (a.length === 0) { a = [0]; }

		if (b.length === 0) { b = [0]; }

		if (a[0] !== b[0] || (a.length === 1 && b.length === 1)) {
			if(a[0] < b[0]){
				return -1;
			}

			if(a[0] > b[0]){
				return 1;
			}

			return 0;

		}

		return this.recursiveCompare(a.slice(1), b.slice(1));
	}
}








