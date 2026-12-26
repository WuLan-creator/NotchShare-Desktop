"""Original MIT mapping of XI2 scroll-valuator increments to bounded wheel steps."""
import math

class ScrollAxes:
    def __init__(self):self.axes={};self.pending={}
    def feed(self,source,values):
        events=[]
        for number,value in values.items():
            key=(source,number)
            if key not in self.axes:continue
            direction,increment=self.axes[key]
            if not math.isfinite(value) or not increment:continue
            amount=self.pending.get(key,0)+value/increment
            steps=math.trunc(amount);self.pending[key]=amount-steps
            # Positive XI2 vertical scroll is down; Windows wheel positive is up.
            steps=steps if direction==2 else -steps
            steps=max(-64,min(64,steps))
            while steps:
                part=max(-8,min(8,steps));events.append({'type':'wheel','axis':'horizontal' if direction==2 else 'vertical','value':part});steps-=part
        return events
