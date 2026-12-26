"""Original MIT relative motion mapping and capture-input proof, independent of IPC."""
import math

class Motion:
    def __init__(self):self.gains={};self.raw_events=0;self.forwarded_events=0
    def decode(self,source,values,raw,capturing):
        original=[float(raw.get(i,0)) for i in (0,1)]
        transformed=[float(values.get(i,0)) for i in (0,1)]
        if not all(math.isfinite(v) and abs(v)<=32768 for v in original+transformed):raise ValueError('kvm_limit')
        if any(original):self.raw_events+=1
        if not capturing:
            for i,(v,r) in enumerate(zip(transformed,original)):
                if abs(r)<.0001 or abs(v)<.0001 or v*r<=0:continue
                ratio=max(.05,min(8,abs(v/r)));key=(source,i)
                self.gains[key]=self.gains.get(key,ratio)*.8+ratio*.2
            return transformed
        # Processed server axes can be clipped by the one-pixel confinement.
        result=[v if v else r*self.gains.get((source,i),1.) for i,(v,r) in enumerate(zip(transformed,original))]
        if any(abs(v)>32768 for v in result):raise ValueError('kvm_limit')
        if any(result):self.forwarded_events+=1
        return result

class InputProof:
    def __init__(self,timeout=1.):self.timeout=timeout;self.started=None;self.proven=False
    def begin(self,now):self.started=now;self.proven=False
    def observe(self):self.proven=True
    def clear(self):self.started=None;self.proven=False
    def expired(self,now):return self.started is not None and not self.proven and now-self.started>=self.timeout
