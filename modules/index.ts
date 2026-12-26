import React from 'react';
import type {ModuleUIProps} from '../ui/sdk/candidate';
import {moduleLabels as t} from '../ui/island/candidate-text';
import {Compact} from './server-ops/ui/Compact';
import {Expanded} from './server-ops/ui/Expanded';
import {Settings} from './server-ops/ui/Settings';

// Explicit imports keep the renderer bundled. No scripts from user directories.
export const builtinModules:ReadonlyArray<{id:string;Compact:React.ComponentType<ModuleUIProps>;Expanded:React.ComponentType<ModuleUIProps>;Settings:React.ComponentType<ModuleUIProps>}>=Object.freeze([
  {id:'server-ops',Compact,Expanded,Settings},
]);

export class ModuleBoundary extends React.Component<{children:React.ReactNode},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  // Never log the thrown value or React component props: they can contain images.
  componentDidCatch(){}
  render(){return this.state.failed?React.createElement('p',{className:'error',role:'alert'},t.moduleCrashed):this.props.children;}
}
