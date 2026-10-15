/**
 * Test stand-in for `@/tw`. The real module wraps react-native primitives with
 * `react-native-css` so `className` works; under react-native-web in jsdom there
 * is nothing to compile it, so these are the plain primitives and `className` is
 * accepted and ignored. Tests assert on content and behaviour, not styling.
 */
import React from 'react';
// At runtime `react-native` is aliased to react-native-web (vitest.screens.config.ts);
// importing it by its real name keeps the types. The lint rule steering code to
// `@/tw` does not apply to the file that implements the stand-in.
/* eslint-disable no-restricted-imports */
import {
    View as RNView,
    Text as RNText,
    Pressable as RNPressable,
    ScrollView as RNScrollView,
    TextInput as RNTextInput,
    TouchableHighlight as RNTouchableHighlight,
} from 'react-native';

type WithClass<P> = P & { className?: string; contentContainerClassName?: string };

function strip<P extends object>(Comp: React.ComponentType<P>) {
    return function Stub({ className: _c, contentContainerClassName: _cc, ...rest }: WithClass<P>) {
        return React.createElement(Comp, rest as P);
    };
}

export const View = strip(RNView);
export const Text = strip(RNText);
export const ScrollView = strip(RNScrollView);
export const Pressable = strip(RNPressable);
export const TextInput = strip(RNTextInput);
export const TouchableHighlight = strip(RNTouchableHighlight);
export const AnimatedScrollView = ScrollView;
export const Link = ({ children }: { children?: React.ReactNode; href?: string }) => <>{children}</>;
export const useCSSVariable = () => undefined;
