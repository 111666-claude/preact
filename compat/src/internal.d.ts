import {
	Component as PreactComponent,
	VNode as PreactVNode,
	FunctionComponent as PreactFunctionComponent,
	PreactElement
} from '../../src/internal';
import { SuspenseProps } from './suspense';

export { ComponentChildren } from '../..';

export { PreactElement };

export interface Component<P = {}, S = {}> extends PreactComponent<P, S> {
	isReactComponent?: object;
	isPureReactComponent?: true;

	// Suspense internal properties
	_childDidSuspend?(
		error: Promise<void>,
		suspendingVNode: VNode,
		oldVNode?: VNode
	): void;
	_onResolve?(): void;
	/** Whether the component's tree is still mounted (false after unmount). */
	_alive?: boolean;
	/** Parent DOM captured before a suspender is parked. */
	_suspenseParentDom?: PreactElement | null;
}

export interface FunctionComponent<P = {}> extends PreactFunctionComponent<P> {
	shouldComponentUpdate?(nextProps: Readonly<P>): boolean;
}

export interface VNode<T = any> extends PreactVNode<T> {
	$$typeof?: symbol;
}

export interface SuspenseState {
	_suspended?: null | VNode<any>;
}

export interface SuspenseComponent extends PreactComponent<
	SuspenseProps,
	SuspenseState
> {
	_pendingSuspensionCount: number;
	_suspenders: Component[];
	_detachOnNextRender: null | VNode<any>;
	_mask?: [string, number];
	/** Terminal state of the current suspension episode. */
	_suspenseStatus?: null | 'pending' | 'resolved' | 'failed';
	/** Generation token invalidating callbacks from superseded episodes. */
	_suspenseGeneration: number;
	/** Whether any event of the current episode rejected. */
	_suspenseEpisodeFailed: boolean;
	/** Whether the boundary is still mounted. */
	_alive: boolean;
	_completeSuspension(): void;
}
