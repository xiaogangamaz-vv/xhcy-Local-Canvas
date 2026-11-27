// Host React bridge: uses the exact React instance provided by InfiniteCanvasRuntime.
type RuntimeShape = {
    React: typeof import("react");
    Fragment: symbol;
};

function getRt(): RuntimeShape {
    const rt = (window as unknown as { InfiniteCanvasRuntime?: RuntimeShape }).InfiniteCanvasRuntime;
    if (!rt?.React) {
        throw new Error("InfiniteCanvasRuntime is not initialized");
    }
    return rt;
}

export const __ic_frag = Symbol.for("ic.ecommerce.fragment");

export function __ic_h(type: unknown, props: Record<string, unknown> | null, ...children: import("react").ReactNode[]) {
    const rt = getRt();
    const resolvedType = type === __ic_frag ? rt.React.Fragment : type;
    return rt.React.createElement(resolvedType as string, props, ...children);
}

export function useState<T>(initial: T | (() => T)) {
    return getRt().React.useState(initial);
}

export function useEffect(effect: () => void | (() => void), deps?: unknown[]) {
    return getRt().React.useEffect(effect, deps);
}

export function useRef<T>(initial: T) {
    return getRt().React.useRef(initial);
}

export function useMemo<T>(factory: () => T, deps: unknown[]) {
    return getRt().React.useMemo(factory, deps);
}
