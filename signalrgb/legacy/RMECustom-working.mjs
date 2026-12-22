export function Name() { return "RMEdiy"; }
export function Version() { return "1.0.0"; }
export function Type() { return "network"; }
export function Publisher() { return "n00bmax"; }
export function Size() { return [1,1]; }
export function DefaultPosition() {return [75, 70]; }
export function DefaultScale(){return 1.0;}

export function ControllableParameters(){
  return [
    {"property":"shutdownColor","group":"lighting","label":"Shutdown Color","description":"This color is applied to the device when the System, or SignalRGB is shutting down","min":"0","max":"360","type":"color","default":"#000000"},
  ];
}

/* global controller:readonly device:readonly service:readonly */

const rmeColors = {
  "Green": [0, [0, 255, 0]],
  "Cyan": [1, [0, 255, 255]],
  "Amber": [2, [200, 191, 0]],
  "Monochrome": [3, [255, 255, 255]],
  "Red": [4, [255, 0, 0]],
  "Orange": [5, [255, 165, 0]],
};

let lastColorSent = -1;

// ----------------------------------------------------

export function Initialize() {
	device.setName(controller.name);
  
	device.createSubdevice("Primary");
	device.setSubdeviceLeds("Primary", ["LED 1"], [[0, 0]]);
	device.setSubdeviceSize("Primary", 1, 1);
  }
  
  export function Render() {
	const rgb = device.subdeviceColor("Primary", 0, 0);
  
	if (!rgb || rgb.length < 3) {
	  device.log("[RMEdiy2] Invalid or empty RGB color");
	  return;
	}
  
	device.log(`[RMEdiy2] Current LED RGB: ${rgb}`);
  
	const colorCode = mapRgbToCode(rgb);
  
	device.log(`[RMEdiy2] Mapped color code: ${colorCode}`);
  
	if (colorCode !== lastColorSent) {
	  lastColorSent = colorCode;
	  sendColorHttpRequest(colorCode);
	}
  }

export function Shutdown() {
	device.log("[RMEdiy] Shutdown called");
}

// ----------------------------------------------------
// Discovery Service

export function DiscoveryService() {
  this.IconUrl = "https://assets.signalrgb.com/brands/custom/lianli/logo.png";
  this.initialized = true;
  this.forceDiscover = function(ipaddress) {
		if(!ipaddress || ipaddress === undefined) {

		} else if (this.isValidIP(ipaddress)) {
			service.log("Forcing Discovery for WLC device at IP: " + ipaddress);
			this.ip = ipaddress;
			this.port = 80;
			this.forced = true;
			this.offline = false;
			this.prepareDiscovery(false);

		} else {

		}
	};
}

export class DiscoveryService {
  constructor() {
    this.initialized = false;
  }

  Initialize() {
    console.log("[RMEdiy] DiscoveryService Initialize called");
  }

  Update() {
    if (!this.initialized) {
      this.initialized = true;
      this.Discovered();
    }
  }

	
    Discovered() {
    console.log("[RMEdiy] DiscoveryService Discovered called");
    this.CreateControllerDevice("RMEdiyDevice1");
  }
  SetPort() {
    this.port = parseInt(port, 10);
    device.log("[RMEdiy] Port set to: " + this.port);
  }
  SetIP(){
    this.ip = ip;
    device.log("[RMEdiy] IP set to: " + this.ip);
  }
  ForceDiscover(){
    if (ip) this.ip = ip;
    if (port) this.port = parseInt(port, 10);
    console.log(`[RMEdiy] Forcing discovery at ${this.ip}:${this.port}`);
    this.Discovered();
  }

  CreateControllerDevice(id) {
    let controller = service?.getController ? service.getController(id) : undefined;
    if (!controller) {
      console.log(`[RMEdiy] Creating new controller with id: ${id}`);
      const cont = new RMEdiyDevice(id);
      if (service?.addController) service.addController(cont);
      if (service?.announceController) service.announceController(cont);
    } else {
      console.log(`[RMEdiy] Controller ${id} exists, updating`);
      controller.updateWithValue(id);
    }
  }
}



// ----------------------------------------------------

class RMEdiyDevice {
  constructor(id) {
    this.id = id;
    this.name = "RMEdiy Device";
    this.ip = "127.0.0.1";
    this.port = 3333;
  }

  updateWithValue(id) {
    this.id = id;
    if (service?.updateController) service.updateController(this);
  }
}

// ----------------------------------------------------
// HTTP Request Helper

function sendColorHttpRequest(colorCode) {
  const url = `http://127.0.0.1:3333/metercolor/${colorCode}`;
  console.log(`[RMEdiy] Sending HTTP GET to: ${url}`);

  XmlHttp.Get(url, (xhr) => {
    if (xhr.readyState === 4) {
      if (xhr.status >= 200 && xhr.status < 300) {
        console.log(`[RMEdiy] HTTP success: ${xhr.responseText}`);
      } else {
        console.log(`[RMEdiy] HTTP error: status ${xhr.status}`);
      }
    }
  }, true);
}

// ----------------------------------------------------
// Color Mapping

function colorDistance(c1, c2) {
  return Math.sqrt(
    (c1[0]-c2[0])**2 +
    (c1[1]-c2[1])**2 +
    (c1[2]-c2[2])**2
  );
}
function mapRgbToCode(rgb) {
	const brightness = (rgb[0] + rgb[1] + rgb[2]) / 3;
  
	// Treat very dark colors as Monochrome
	if (brightness < 50) {
	  return rmeColors["Monochrome"][0];
	}
  
	let closestCode = 0;
	let smallestDist = Number.MAX_VALUE;
  
	for (const [key, [code, colRgb]] of Object.entries(rmeColors)) {
	  const dist = colorDistance(rgb, colRgb);
	  if (dist < smallestDist) {
		smallestDist = dist;
		closestCode = code;
	  }
	}
  
	return closestCode;
  }

// ----------------------------------------------------
// Simple XMLHttpRequest Helper

class XmlHttp {
  static Get(url, callback, async = false){
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url, async);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.onreadystatechange = callback.bind(null, xhr);
    xhr.send();
  }
}

export function ImageUrl() {
  return "https://assets.signalrgb.com/partners/lian-li/logo.png";
}
