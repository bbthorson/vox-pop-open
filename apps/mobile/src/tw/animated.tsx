/**
 * Reanimated components that also accept `className`.
 *
 * `createAnimatedComponent` wraps the **CSS-enabled** primitives from
 * `./index`, not react-native's raw ones — order matters. Wrapping the raw
 * `View` would produce a component that takes an animated `style` but drops
 * `className` silently, which is the same failure the styling firewall exists
 * to prevent.
 *
 * Reach for these only where a value has to change on the UI thread every
 * frame (the skeleton pulse, playback progress). A one-shot transition is
 * better expressed as a class.
 */

import RNAnimated from 'react-native-reanimated';
import { View } from './index';

export const AnimatedView = RNAnimated.createAnimatedComponent(View);
