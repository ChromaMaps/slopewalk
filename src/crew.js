// =====================================================================================================
//  CREW facade (src/crew.js) — lazy-loads field crew, instruments, ground vehicles & helicopter on demand
// =====================================================================================================
import { vox, plain, bodyMat, disposeObj } from './crew-vox.js';

const HATS = ['#f2c300', '#f07a1f', '#d63a2f', '#2f7de1', '#3aa65a', '#8a5cd6', '#e65a9a', '#f4f6f7'];
const GESTURES = ['wave', 'point', 'thumbs', 'shrug', 'clap', 'laugh', 'look'];
const INSTR_TYPES = ['SAA', 'SI', 'Water level', 'Survey Pin'];
const TRK_D = { cgH: .9, wheelR: .42, wheelbase: 3.7, track: 1.75 };
const ARGO_D = { cgH: .6, wheelR: .28, half: 1.1, track: 1.44 };
const TRAILER_D = { L: 3.4, h: .58, wheelR: .33, half: 1.08, axles: [3.05, 3.75], deckTop: .62 };
const HELI_D = { skidH: 1.35, rotorR: 5.1 };

let actorsP = null, groundP = null, heliP = null;

export const CREW = {
  HATS, GESTURES, INSTR_TYPES, TRK_D, ARGO_D, TRAILER_D, HELI_D,
  vox, plain, bodyMat, disposeObj,
  makeCharacter: null, boardPose: null, makeInstrument: null,
  makeTruck: null, makeArgo: null, makeTrailer: null, towStep: null, poseTrailer: null,
  makeHeli: null,
  loadActors() {
    return actorsP ||= import('./crew-actors.js').then(m => {
      CREW.makeCharacter = m.makeCharacter;
      CREW.boardPose = m.boardPose;
      CREW.makeInstrument = m.makeInstrument;
      return CREW;
    });
  },
  loadGround() {
    return groundP ||= import('./crew-ground.js').then(m => {
      CREW.makeTruck = m.makeTruck;
      CREW.makeArgo = m.makeArgo;
      CREW.makeTrailer = m.makeTrailer;
      CREW.towStep = m.towStep;
      CREW.poseTrailer = m.poseTrailer;
      return CREW;
    });
  },
  loadHeli() {
    return heliP ||= import('./crew-heli.js').then(m => {
      CREW.makeHeli = m.makeHeli;
      return CREW;
    });
  },
  loadAll() {
    return Promise.all([CREW.loadActors(), CREW.loadGround(), CREW.loadHeli()]).then(() => CREW);
  },
};
