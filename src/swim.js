import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// One reusable float for the local walker. Keep vehicle and remote avatars independent.
let duck = null;
const s = {t:0, spd:0, stroke:0};
function paintGeo(geometry, hex) {
  const color = new THREE.Color(hex);
  const values = new Float32Array(geometry.attributes.position.count * 3);
  for (let i=0; i<values.length; i+=3) color.toArray(values,i);
  geometry.setAttribute('color', new THREE.BufferAttribute(values,3));
  return geometry;
}
function makeDuck() {
  const geo = (() => {
    const gold = '#ffca16', lemon = '#ffe357';
    const pieces = [paintGeo(new THREE.TorusGeometry(.58,.172,12,40).rotateX(Math.PI/2),gold)];
    const oval = (x,y,z,a,b,c,color) => pieces.push(paintGeo(
      new THREE.SphereGeometry(1,16,10).scale(a,b,c).translate(x,y,z),color));
    oval(0,.17,.56,.153,.24,.15,gold);
    oval(0,.39,.60,.231,.221,.218,lemon);
    oval(0,.35,.81,.16,.057,.127,'#ff7d21');
    oval(0,.307,.80,.135,.028,.10,'#e75a14');
    oval(0,.11,-.62,.145,.135,.168,lemon);
    oval(0,.20,-.70,.078,.087,.09,gold);
    for (const side of [-1,1]) {
      oval(side*.174,.445,.737,.041,.05,.04,'#212338');
      oval(side*.186,.462,.763,.013,.014,.013,'#ffffff');
      oval(side*.685,.05,-.06,.099,.11,.265,lemon);
      oval(side*.17,.365,.74,.044,.023,.031,'#ff9850');
    }
    const joined = mergeGeometries(pieces);
    for (const piece of pieces) piece.dispose();
    return joined;
  })();
  const ring = new THREE.Mesh(geo,new THREE.MeshLambertMaterial({vertexColors:true}));
  ring.position.y = 0.855;

  return ring;
}

export function swimPose(ch, dt, speed) {
  if (!ch) {
    duck?.removeFromParent();
    return;
  }
  const {upper, armL, armR} = ch;
  const body = upper.parent;
  // Both leg pivots are siblings of the torso, at the same hip height.
  const legL = body.children.find(o => o.isGroup && o.position.x < 0 && o !== upper);
  const legR = body.children.find(o => o.isGroup && o.position.x > 0 && o !== upper);
  if (!legL || !legR) return;
  s.t += dt;
  s.spd = speed;
  if (!duck) duck = makeDuck();
  if (duck.parent !== body) body.add(duck);
  duck.visible = true;
  const power = Math.min(1, s.spd/1.6);
  s.stroke = ((s.stroke || 0) + dt*(1.7+3.9*power)) % (2*Math.PI);
  const paddle = Math.sin(s.stroke), sweep = Math.cos(s.stroke);
  body.position.y = .043*Math.sin(s.t*2.6) + power*.02*sweep;
  body.position.z = body.rotation.x = 0;
  duck.rotation.z = .044*paddle;
  duck.rotation.x = .035*sweep;
  upper.rotation.x = .10 + .08*power;
  upper.rotation.y = .11*paddle*power;
  armL.rotation.set(-.14 + .83*paddle*power,0,-1.02 + .22*sweep);
  armR.rotation.set(-.14 - .83*paddle*power,0, 1.02 + .22*sweep);
  legL.rotation.x = .68 + .35*paddle;
  legR.rotation.x = .68 - .35*paddle;

}
