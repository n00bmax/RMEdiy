"""Runs the Home Assistant integration against small stand-ins for Home Assistant.

    python tools/ha-check.py

compileall proves the files parse. This proves that a service call reaches the
API, and that a frame writes only the entities it changed.
"""

import asyncio
import importlib
import inspect
import os
import sys
import time
import types

def mod(n,**k):
    m=types.ModuleType(n); m.__dict__.update(k); sys.modules[n]=m; return m
class G:
    def __class_getitem__(c,i): return c
class CE(G):
    def __init__(s,c): s.coordinator=c
    def async_write_ha_state(s): W.append(s)
    @property
    def available(s): return s.coordinator.last_update_success
class DUC(G): 
    def __init__(s,*a,**k): s.last_update_success=True; s.data=None; s.L=[]
    def async_update_listeners(s): [f() for f in s.L]
    def async_set_updated_data(s,d): s.data=d; s.async_update_listeners()
class HE(Exception): pass
W=[]
for n in('homeassistant','homeassistant.helpers','homeassistant.components'): mod(n)
mod('homeassistant.core',HomeAssistant=object,callback=lambda f:f); mod('homeassistant.exceptions',HomeAssistantError=HE)
mod('homeassistant.helpers.entity',DeviceInfo=dict); mod('homeassistant.helpers.update_coordinator',CoordinatorEntity=CE,DataUpdateCoordinator=DUC,UpdateFailed=HE)
mod('homeassistant.const',SIGNAL_STRENGTH_DECIBELS='dB',UnitOfFrequency=types.SimpleNamespace(HERTZ='Hz'))
class NE: pass
mod('homeassistant.components.number',NumberEntity=NE,NumberMode=types.SimpleNamespace(BOX=1,SLIDER=2))
mod('aiohttp',ClientError=OSError,ClientSession=object,WSMsgType=object)
pk=types.ModuleType('rm'); pk.__path__=[os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),'home_assistant_rmediy')]; sys.modules['rm']=pk
mod('rm.const',DOMAIN='rmediy')
C=importlib.import_module('rm.coordinator'); N=importlib.import_module('rm.number')
c=C.RmeDiyCoordinator(None,None); c.status={'totalmix':{'online':True,'master':-3.0}}
f=lambda lv:[{'id':i,'key':f'out/{i}','name':str(i),'level':lv if i==2 else 0.0,'mute':False} for i in range(200)]
c._handle_frame({'type':'channels','data':f(0.0)})
es=[N.TotalMixLevelEntity(c,ch) for ch in c.channels.values()]+[N.TotalMixMasterEntity(c)]
c.L=[e._handle_coordinator_update for e in es]
for e in es: e.async_write_ha_state()
def n(fr): W.clear(); c._handle_frame(fr); return len(W)
assert n({'type':'channels','data':f(0.0)})==0
assert n({'type':'channels','data':f(-6.0)})==1 and W[0].native_value==-6.0
assert n({'type':'meters','data':{'out/2':-9.0}})==0
assert n({'type':'status','data':{'totalmix':{'online':True,'master':-10.0}}})==1
assert n({'type':'status','data':{'totalmix':{'online':False,'master':-10.0}}})==201
c.status['totalmix']['online']=True; [e.async_write_ha_state() for e in es]
c.channels[2]['level']=-20.0; es[2].async_write_ha_state()     # shown ahead of the answer
assert n({'type':'channels','data':f(-6.0)})==1                 # refused, so put right
got=[]; off=c.async_add_meter_listener(lambda:got.append(1)); c._last_meter_notify=-9; n({'type':'meters','data':{}}); off(); assert got==[1]

# The one-of-a-kind entities compare everything they show, and show no time of
# the last message, which would be a new state on every frame.
class BE:
    @property
    def state(s): return s.is_on
mod('homeassistant.components.binary_sensor',BinarySensorDeviceClass=types.SimpleNamespace(CONNECTIVITY=1,PROBLEM=2),BinarySensorEntity=BE)
mod('homeassistant.components.switch',SwitchEntity=BE)
B=importlib.import_module('rm.binary_sensor'); S=importlib.import_module('rm.switch')
o=B.TotalMixOnlineBinarySensor(c); y=S.MeterColorSyncSwitch(c); c.L=[o._handle_coordinator_update,y._handle_coordinator_update]
for e in(o,y): e.async_write_ha_state()
st=lambda t,on:{'type':'status','data':{'totalmix':{'online':on,'last_feedback':t}}}
n(st('1',True)); assert n(st('2',True))==0 and n(st('3',False))>=1 and o in W and y not in W

# A watch is a sensor from the moment it is made, and unavailable when it is gone
# or cannot be judged.
made=[]; subs=[]; ent=types.SimpleNamespace(async_on_unload=lambda f:None); c.async_add_listener=lambda f:subs.append(f)
wf=lambda *ws:{'type':'status','data':{'totalmix':{'online':True},'watches':list(ws)}}
w1={'id':'w1','name':'TV','kind':'silent','channels':['in/0'],'db':-60,'seconds':30,'active':False,'problem':''}
c._handle_frame(wf()); B.add_watch_entities(ent,c,made.extend); assert not made
c.L=subs; c._handle_frame(wf(w1)); c._handle_frame(wf(w1)); assert len(made)==1 and made[0].available and not made[0].is_on
c.L=[made[0]._handle_coordinator_update]; made[0].async_write_ha_state(); assert n(wf(w1))==0 and n(wf({**w1,'active':True}))==1 and made[0].is_on
assert n(wf({**w1,'problem':'x'}))==1 and not made[0].available; c._handle_frame(wf()); assert not made[0].available
c.L=[]

# The meter colour is the pushed value, "Synced" ends when the unit stops
# answering, and the main output follows the status frames.
mod('homeassistant.components.select',SelectEntity=BE)
L=importlib.import_module('rm.select')
c.meter_color={'options':['Green','Cyan','Amber'],'current':0}; m=L.MeterColorSelect(c)
c._handle_frame({'type':'adi','data':{'12':{'33':2}}}); assert m.current_option=='Amber'
a=B.AdiConnectedBinarySensor(c)
adi=lambda **k:c._handle_frame({'type':'status','data':{'adi':{'name':'ADI-2',**k},'totalmix':{'main_destination':6}}})
adi(status_loaded=True,online=False); assert not a.is_on and not m.available and c.main_destination==6
adi(status_loaded=True,online=True); assert a.is_on and m.available
adi(status_loaded=True); assert a.is_on and m.available
c._handle_frame({'type':'channels','data':f(0.0)[:100]}); c.status={'totalmix':{'online':True}}; assert es[2].available and not es[150].available,'a removed channel stays available'
print('entities ok')

# Services: Home Assistant awaits only a real coroutine function.
sys.modules['homeassistant.core'].ServiceCall=object
cv=mod('homeassistant.helpers.config_validation',string=str,ensure_list=lambda v:v if isinstance(v,list) else [v]); mod('homeassistant.helpers',config_validation=cv)
class V:
    def __getattr__(s,n): return lambda *a,**k:(a[0] if a and n in('Required','Optional') else object())
sys.modules['voluptuous']=V()
s=importlib.import_module('rm.services'); api=sys.modules['rm.api']
reg={}
class Svc:
    def has_service(self,*a): return False
    def async_register(self,d,n,h,schema=None): reg[n]=h
calls=[]
class A:
    async def async_set_mix_send(self,*a): calls.append(a)
    async def async_send_osc(self,*a): raise api.RmeDiyApiError('refused')
async def scan(): calls.append('scan')
co=types.SimpleNamespace(api=A(),async_scan_madi=scan,async_update_listeners=lambda:None); hass=types.SimpleNamespace(services=Svc(),data={'rmediy':{'x':co}})
async def main():
    await s.async_register_services(hass)
    assert all(inspect.iscoroutinefunction(h) for h in reg.values()),'HA would not await these'
    await reg['set_send'](types.SimpleNamespace(data=dict(bus='in',source=0,destination=52,level=-6.0)))
    assert calls==[('in',0,52,-6.0)]
    await reg['scan_madi'](types.SimpleNamespace(data={})); assert calls[-1]=='scan','scan_madi does not scan'
    try: await reg['send_osc'](types.SimpleNamespace(data=dict(address='/x'))); raise SystemExit('no error')
    except HE as e: assert 'refused' in str(e)
    print('services ok',len(reg))
asyncio.run(main())
