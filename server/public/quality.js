(function(root){
'use strict';
function nextQuality(level,good,sample){
 if(!sample||!Number.isFinite(sample.rtt))return {level,good:0};
 const bad=sample.rtt>.35||(Number.isFinite(sample.loss)&&sample.loss>.08);
 const healthy=sample.rtt<.15&&(!Number.isFinite(sample.loss)||sample.loss<.02);
 if(bad)return {level:Math.min(2,level+1),good:0};
 if(healthy&&good>=2)return {level:Math.max(0,level-1),good:0};
 return {level,good:healthy?good+1:0};
}
const profiles=[{height:720,scaleResolutionDownBy:1,maxBitrate:1800000,maxFramerate:30},{height:480,scaleResolutionDownBy:1.5,maxBitrate:900000,maxFramerate:24},{height:360,scaleResolutionDownBy:2,maxBitrate:450000,maxFramerate:15}];
const api={nextQuality,profiles};if(typeof module==='object'&&module.exports)module.exports=api;else root.CarQuality=api;
})(typeof globalThis==='object'?globalThis:this);
