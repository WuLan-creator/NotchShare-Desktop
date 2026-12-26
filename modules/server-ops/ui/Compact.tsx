import React from 'react';
import type {ModuleUIProps} from '../../../ui/sdk/candidate';
import {moduleLabels as t} from '../../../ui/island/candidate-text';

export function Compact({view}:ModuleUIProps){
  const count=view?.enabled?Math.max(view.total_pending||0,view.requests.filter(r=>['pending','shown','rejected'].includes(r.state)&&r.expires>Date.now()/1000&&r.failures<3).length):0;
  return count?<span className="module-badge">{count} {t.urgent}</span>:null;
}
