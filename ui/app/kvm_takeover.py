"""Original MIT deliberate pointer takeover; injected events must never enter here."""
import math

class Takeover:
    def __init__(self):self.reset()
    def reset(self):
        self.source=None;self.started=self.last=None;self.x=self.y=self.path=self.extent=0.
    def move(self,source,dx,dy,now):
        if not all(math.isfinite(value) for value in (dx,dy,now)):return False
        now=int(now*1000)
        step=math.hypot(dx,dy)
        if step<.5 or step>32768:return False
        if self.source!=source or self.last is None or now-self.last>180 or now<self.last:
            self.reset();self.source=source;self.started=now
        self.last=now;self.x+=dx;self.y+=dy;self.path+=step;self.extent=max(self.extent,math.hypot(self.x,self.y))
        return now-self.started>800 and self.path>=80 and self.extent>=40
