'use strict';
// Stable GUI bootstrap: no version-specific login startup path or shell command.
const fs=require('node:fs'),path=require('node:path');
const at=process.argv.indexOf('--install-root');
if(at<0)throw new Error('install_root_required');
const root=path.resolve(process.argv[at+1]);
const kit=path.join(__dirname,'distribution');
if(fs.existsSync(path.join(kit,'public-channel.json')))require('./install.cjs').provision(root,kit,process.execPath);
const current=JSON.parse(fs.readFileSync(path.join(root,'current.json'),'utf8'));
if(!Number.isSafeInteger(current.version)||current.version<1)throw new Error('invalid_version');
process.env.NOTCH_INSTALL_ROOT=root;process.env.NOTCH_RELEASE_VERSION=String(current.version);
require(path.join(root,'releases',String(current.version),'ui/app/candidate.cjs'));
