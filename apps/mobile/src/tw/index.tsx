/**
 * CSS-enabled React Native primitives.
 *
 * Metro is configured with `globalClassNamePolyfill: false` (see
 * metro.config.js), so `className` is not patched onto every react-native
 * export. Components opt in by being wrapped with `useCssElement` here. The
 * tradeoff is deliberate: the polyfill monkey-patches the entire react-native
 * surface, which is a large blast radius for a tree that also hosts op-sqlite
 * and RNFirebase native modules.
 *
 * Import these instead of react-native's:
 *
 *   import { View, Text, Pressable } from '@/tw';
 *
 * Anything not wrapped here still works — it just ignores `className` and
 * needs a `style` prop.
 */

import React from 'react';
import {
    View as RNView,
    Text as RNText,
    Pressable as RNPressable,
    ScrollView as RNScrollView,
    TouchableHighlight as RNTouchableHighlight,
    TextInput as RNTextInput,
    StyleSheet,
    type ViewStyle,
} from 'react-native';
import Animated from 'react-native-reanimated';
import { Link as RouterLink } from 'expo-router';
import {
    useCssElement,
    useNativeVariable as useFunctionalVariable,
} from 'react-native-css';

/**
 * `useCssElement` is declared as
 * `<const C extends ReactComponent<any>, const M extends StyledConfiguration<C>>`.
 * Resolving `StyledConfiguration<C>` enumerates every valid prop->style-prop
 * pair for the component, and on large prop surfaces — ScrollView, or anything
 * through Reanimated's `createAnimatedComponent` — that exceeds TypeScript's
 * union complexity limit and fails to compile (TS2590).
 *
 * Those generics exist to infer a mapping we already know statically, so we
 * erase them once here. Type safety is unaffected at the boundary that matters:
 * each wrapper below still declares its own props and return type, which is
 * what call sites see. Only the library's internal inference is bypassed.
 */
const cssElement = useCssElement as unknown as (
    component: unknown,
    props: object,
    mapping: Record<string, string>,
) => React.ReactElement;

const STYLE_ONLY = { className: 'style' };
const SCROLL_VIEW_MAPPING = {
    className: 'style',
    contentContainerClassName: 'contentContainerStyle',
};

export type ViewProps = React.ComponentProps<typeof RNView> & { className?: string };

export const View = (props: ViewProps): React.ReactElement =>
    cssElement(RNView, props, STYLE_ONLY);
View.displayName = 'CSS(View)';

export type TextProps = React.ComponentProps<typeof RNText> & { className?: string };

export const Text = (props: TextProps): React.ReactElement =>
    cssElement(RNText, props, STYLE_ONLY);
Text.displayName = 'CSS(Text)';

export type ScrollViewProps = React.ComponentProps<typeof RNScrollView> & {
    className?: string;
    contentContainerClassName?: string;
};

export const ScrollView = (props: ScrollViewProps): React.ReactElement =>
    cssElement(RNScrollView, props, SCROLL_VIEW_MAPPING);
ScrollView.displayName = 'CSS(ScrollView)';

export type PressableProps = React.ComponentProps<typeof RNPressable> & { className?: string };

export const Pressable = (props: PressableProps): React.ReactElement =>
    cssElement(RNPressable, props, STYLE_ONLY);
Pressable.displayName = 'CSS(Pressable)';

export type TextInputProps = React.ComponentProps<typeof RNTextInput> & { className?: string };

export const TextInput = (props: TextInputProps): React.ReactElement =>
    cssElement(RNTextInput, props, STYLE_ONLY);
TextInput.displayName = 'CSS(TextInput)';

/** expo-router's Link, with the sub-components re-attached after wrapping. */
export const Link = (
    props: React.ComponentProps<typeof RouterLink> & { className?: string },
): React.ReactElement => cssElement(RouterLink, props, STYLE_ONLY);

Link.Trigger = RouterLink.Trigger;
Link.Menu = RouterLink.Menu;
Link.MenuAction = RouterLink.MenuAction;
Link.Preview = RouterLink.Preview;

export const AnimatedScrollView = (
    props: React.ComponentProps<typeof Animated.ScrollView> & {
        className?: string;
        contentContainerClassName?: string;
    },
): React.ReactElement => cssElement(Animated.ScrollView, props, SCROLL_VIEW_MAPPING);

/**
 * TouchableHighlight takes `underlayColor` as a prop, not a style, so it has to
 * be lifted back out of the flattened style object before it reaches RN.
 */
function TouchableHighlightWithUnderlay(
    props: React.ComponentProps<typeof RNTouchableHighlight>,
) {
    // Tailwind can only produce style keys, so `underlayColor` arrives inside the
    // flattened style object. StyleSheet.flatten types the result as ViewStyle,
    // which has no such key — hence the widened local type.
    const flattened = (StyleSheet.flatten(props.style) ?? {}) as ViewStyle & {
        underlayColor?: string;
    };
    const { underlayColor, ...style } = flattened;
    return <RNTouchableHighlight underlayColor={underlayColor} {...props} style={style} />;
}

export const TouchableHighlight = (
    props: React.ComponentProps<typeof RNTouchableHighlight> & { className?: string },
): React.ReactElement => cssElement(TouchableHighlightWithUnderlay, props, STYLE_ONLY);
TouchableHighlight.displayName = 'CSS(TouchableHighlight)';

/**
 * Read a CSS variable from JS. On native this resolves through react-native-css's
 * variable store; on web it hands back a `var()` reference for the browser to
 * resolve. Prefer a className — reach for this only when an API demands a color
 * string (canvas fills, navigator tint props).
 */
export const useCSSVariable =
    process.env.EXPO_OS !== 'web'
        ? useFunctionalVariable
        : (variable: string) => `var(${variable})`;
