/* Adapted from Quick Pill Island.jsx's motion.div and strict boundary.
 * Copyright (c) 2025 Piko Can Fly. MIT; see LICENSE in this directory.
 * NotchShare: native rectangle morph, accessible five-page content, glass layer.
 */
import React from 'react';
import {motion,useReducedMotion,type HTMLMotionProps} from 'framer-motion';
export function QuickPillSurface({children,...props}:Omit<HTMLMotionProps<'main'>,'children'>&{children:React.ReactNode}){
  const reduce=useReducedMotion();
  return <motion.main {...props} initial={false} animate={{boxShadow:props.className?.includes('expanded')?'inset 0 1px 0 #ffffff55, inset 0 -1px 0 #ffffff12':'inset 0 1px 0 #ffffff38, inset 0 -1px 0 #ffffff0c'}} transition={reduce?{duration:0}:{type:'spring',stiffness:380,damping:35,mass:.6}}>
    <div className="glass-reflection" aria-hidden="true"/>{children}
  </motion.main>;
}
