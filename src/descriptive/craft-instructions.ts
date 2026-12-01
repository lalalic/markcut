// Editorial reasoning is inert metadata, never an effect or render command.
export const craftKeys=["instruction-timeline","instruction-shot","instruction-picture","instruction-sound","instruction-text"] as const;
export type CraftInstructions=Partial<Record<typeof craftKeys[number],string>>;
export function craftInstructions(value:Record<string,unknown>|object):CraftInstructions {
  const result:CraftInstructions={};
  for(const k of craftKeys){
    const v=(value as Record<string,unknown>)[k];
    if(v===undefined)continue;
    if(typeof v!=="string"||!v.trim())throw Error(k+" requires nonempty reasoning text");
    result[k]=v;
  }
  return result;
}
