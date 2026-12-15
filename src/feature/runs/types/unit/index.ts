export type {
  SingleUnitDescriptor,
  SingleUnitState,
  SingleUnitView,
  UnitAdmission,
  UnitScope,
} from './model.ts';
export { singleUnitScope, sameUnitScope, assertUnitScope, singleUnitView } from './scope.ts';
export { checkedSingleUnit } from './validate.ts';
export {
  checkedImplementationContinuation,
  type ImplementationContinuation,
} from './continuation.ts';
