/**
 * CSS-enabled image, on expo-image.
 *
 * Tailwind emits `object-fit`/`object-position` (CSS names) but expo-image
 * takes `contentFit`/`contentPosition` as props. They're remapped out of the
 * flattened style here so `className="object-cover"` works the way it reads.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import Animated from 'react-native-reanimated';
import { Image as ExpoImage } from 'expo-image';
import { useCssElement } from 'react-native-css';

// Generics erased for the same reason as in ./index.tsx — see the note there.
const cssElement = useCssElement as unknown as (
    component: unknown,
    props: object,
    mapping: Record<string, string>,
) => React.ReactElement;

const AnimatedExpoImage = Animated.createAnimatedComponent(ExpoImage);

function CSSImage(props: React.ComponentProps<typeof AnimatedExpoImage>) {
    // @ts-expect-error — objectFit/objectPosition are CSS-only keys that Tailwind
    // emits into the style object; they are lifted to props below.
    const { objectFit, objectPosition, ...style } = StyleSheet.flatten(props.style) ?? {};

    return (
        <AnimatedExpoImage
            contentFit={objectFit}
            contentPosition={objectPosition}
            {...props}
            source={typeof props.source === 'string' ? { uri: props.source } : props.source}
            // @ts-expect-error — style is remapped above
            style={style}
        />
    );
}

export type ImageProps = React.ComponentProps<typeof CSSImage> & { className?: string };

export const Image = (props: ImageProps): React.ReactElement =>
    cssElement(CSSImage, props, { className: 'style' });
Image.displayName = 'CSS(Image)';
