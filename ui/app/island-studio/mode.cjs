'use strict'

// Installed builds use their signed release tree and the regular updater.
// A stale environment variable must never reactivate the v102 core swap.
function isRelease(env=process.env) {
  const version = env.NOTCH_RELEASE_VERSION
  return /^[1-9]\d*$/.test(version) && Number.isSafeInteger(Number(version)) && Number(version) >= 103
}
function isTrial(env=process.env) {
  return env.NOTCH_STUDIO_ATTACHED === '1' && !isRelease(env)
}
function isStudio(env=process.env) {
  return isRelease(env) || isTrial(env)
}

module.exports={isRelease,isTrial,isStudio}
