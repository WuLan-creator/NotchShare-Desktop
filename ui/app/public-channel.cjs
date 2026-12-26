'use strict';
// Select the channel at installation. A public install never reads private update credentials.
const fs=require('node:fs'),path=require('node:path');
function isPublic(root=process.env.NOTCH_INSTALL_ROOT){
  return (!root&&!!process.versions.electron)||!!root&&fs.existsSync(path.join(root,'public-channel.json'));
}
module.exports={isPublic};
