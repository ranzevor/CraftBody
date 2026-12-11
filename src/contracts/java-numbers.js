/** Java数值窄化，包含饱和和NaN。 @param {number} value */
export function javaInt32(value){return Number.isNaN(value)?0:value>=2147483647?2147483647:value<=-2147483648?-2147483648:Math.trunc(value)||0;}
/** Mth.floor(double)保留signed32递减溢出。 @param {number} value */
export function javaFloor(value){const narrowed=javaInt32(value);return value<narrowed?(narrowed-1)|0:narrowed;}
