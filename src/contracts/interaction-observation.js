import { blockObservationSchema } from './block-observation.js';

/** @typedef {import('./block-observation.js').BlockObservation} Visible */
/** @typedef {import('./block-work.js').Face} Face */
/** @typedef {Readonly<Visible['position'] & {face?:Face}>} InteractionTarget */
/** @typedef {Visible['reason']|'out_of_reach'|'face_unreachable'} InteractionReason */
/** @typedef {Readonly<Pick<Visible,'position'|'dimension'|'coverage'|'face'> & {
 * withinReach:boolean|null,needsTurn:boolean|null,reason:InteractionReason
 * }>} InteractionObservation */

const flag={type:'boolean'},none={const:null},maybe={type:['boolean','null']};
const complete={type:'object',properties:{complete:{const:true}}};
const {position,dimension,face,coverage}=blockObservationSchema.properties;
const reached={dimension:{type:'string'},withinReach:{const:true},coverage:complete};

// 只表达当前眼位的几何条件。已知超距、指定面不可达与缺少观察分别编码。
export const interactionObservationSchema={
  type:'object',minProperties:7,additionalProperties:false,
  properties:{position,dimension,face,withinReach:maybe,needsTurn:maybe,coverage,
    reason:{enum:['not_loaded','not_visible','not_synced','out_of_bounds','out_of_range','unsupported',
      'expired','out_of_reach','face_unreachable',null]}},
  if:{properties:{reason:none}},
  then:{properties:{...reached,face:{type:'string'},needsTurn:flag}},
  else:{
    properties:{face:none,needsTurn:none},
    if:{properties:{reason:{const:'face_unreachable'}}},
    then:{properties:reached},
    else:{
      if:{properties:{reason:{const:'out_of_reach'}}},
      then:{properties:{...reached,withinReach:{const:false}}},
      else:{properties:{withinReach:none,coverage:{type:'object',properties:{complete:{const:false}}}}}
    }
  }
};
