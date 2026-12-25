// =====================================================================================================
//  CREW facade (src/crew.js) — assembles field crew, instruments, ground vehicles & helicopter
// =====================================================================================================
import { vox, plain, bodyMat, disposeObj } from './crew-vox.js';
import { HATS, GESTURES, makeCharacter, boardPose, INSTR_TYPES, makeInstrument } from './crew-actors.js';
import { TRK_D, ARGO_D, TRAILER_D, makeTruck, makeArgo, makeTrailer, towStep, poseTrailer } from './crew-ground.js';
import { HELI_D, makeHeli } from './crew-heli.js';

export const CREW = {
  makeInstrument, INSTR_TYPES, makeTrailer, towStep, poseTrailer, TRAILER_D,
  makeCharacter, makeTruck, makeHeli, makeArgo, boardPose, HATS, GESTURES,
  TRK_D, HELI_D, ARGO_D, vox, plain, bodyMat, disposeObj,
};
