import React from 'react';
import {createRoot} from 'react-dom/client';
import {Candidate} from './candidate-pages';
import './candidate.css';
const root=document.getElementById('root');if(!root)throw new Error('candidate_root_missing');createRoot(root,{onCaughtError:()=>{}}).render(<Candidate/>);
