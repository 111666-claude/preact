import { Component, Fragment, createElement, options } from 'preact';
import {
	COMPONENT_FORCE,
	MODE_HYDRATE,
	REF_DETACHED,
	UNDEFINED,
	VNODE_MARKER
} from '../../src/constants';
import { useId } from 'preact/hooks';
import { assign } from './util';

/**
 * Suspension promises whose settlement was a rejection, keyed by the promise
 * that was thrown. A component without its own status cache keeps re-throwing
 * the same settled promise when retried; the `_catchError` wrapper below turns
 * that repeat throw into the original rejection reason routed through the
 * ordinary error-boundary chain, so a rejected Suspense request reaches the
 * nearest still-mounted error boundary exactly like an error thrown from render.
 *
 * The record's `reported` flag makes the delivery happen once per failed
 * episode: the reveal and the queued suspender re-render can both re-throw the
 * same promise in one flush.
 * @type {WeakMap<Promise<any>, { reason: any, reported: boolean }>}
 */
const rejectedSuspensions = new WeakMap();

function initSuspenseHooks() {
	const oldCatchError = options._catchError;
	options._catchError = (error, newVNode, oldVNode, errorInfo) => {
		if (error && error.then) {
			const rejection = rejectedSuspensions.get(error);
			if (rejection) {
				if (!rejection.reported) {
					rejection.reported = true;
					// Go through the current hook chain (debug, devtools, ...) so
					// the reason keeps its error category and component stack.
					return options._catchError(
						rejection.reason,
						newVNode,
						oldVNode,
						errorInfo
					);
				}
				// Duplicate re-throw of an already delivered failure: the first
				// delivery already queued the nearest error boundary.
				return;
			}

			/** @type {import('./internal').Component} */
			let component;
			let vnode = newVNode;

			while ((vnode = vnode._parent)) {
				if ((component = vnode._component) && component._childDidSuspend) {
					// A boundary that unmounted while its promise was in flight is
					// no longer a valid target: keep walking to an outer live one.
					if (component._alive === false) continue;
					// A component that suspends before ever committing has no state
					// worth keeping; mounted ones keep their hooks while parked.
					if (oldVNode && !oldVNode._component)
						newVNode._component.__hooks = UNDEFINED;
					// Don't call oldCatchError if we found a Suspense
					return component._childDidSuspend(error, newVNode, oldVNode);
				}
			}
		}
		oldCatchError(error, newVNode, oldVNode, errorInfo);
	};

	const oldUnmount = options.unmount;
	options.unmount = vnode => {
		/** @type {import('./internal').Component} */
		const component = vnode._component;
		if (component && component._onResolve) {
			component._onResolve();
		}

		if (oldUnmount) oldUnmount(vnode);
	};
}

function detachedClone(vnode, detachedParent, parentDom) {
	if (vnode) {
		const hooks = vnode._component && vnode._component.__hooks;
		if (hooks) {
			hooks._list.forEach(effect => {
				// Only effects carry `_passive`; clearing `_args` makes them run
				// again when the tree is revealed, memo/ref state stays intact.
				if (effect._passive != null) {
					if (typeof effect._cleanup == 'function') effect._cleanup();
					effect._cleanup = effect._args = UNDEFINED;
				}
			});
			// Drop effects queued by the aborted render; `options._render` swaps in
			// a fresh `_pendingEffects` array before anything is pushed again, so
			// sharing one empty array here is safe.
			hooks._pendingEffects = vnode._component._renderCallbacks = [];
		}

		// Unmounting the clone detaches DOM refs; flag the original so the
		// reveal attaches them again.
		if (typeof vnode.type == 'string') vnode._flags |= REF_DETACHED;

		vnode = assign({ constructor: VNODE_MARKER }, vnode);
		if (vnode._component != null) {
			if (vnode._component._parentDom == parentDom) {
				vnode._component._parentDom = detachedParent;
			}

			vnode._component._bits |= COMPONENT_FORCE;

			// Keep component refs attached while parked, as object refs already are
			vnode._component = vnode.ref = null;
		}

		vnode._children =
			vnode._children &&
			vnode._children.map(child =>
				detachedClone(child, detachedParent, parentDom)
			);
	}

	return vnode;
}

function removeOriginal(vnode, detachedParent, originalParent) {
	if (vnode && originalParent) {
		vnode._original = null;
		vnode._children =
			vnode._children &&
			vnode._children.map(child =>
				removeOriginal(child, detachedParent, originalParent)
			);

		if (vnode._component) {
			if (vnode._component._parentDom == detachedParent) {
				if (vnode._dom) {
					originalParent.appendChild(vnode._dom);
				}
				vnode._component._bits |= COMPONENT_FORCE;
				vnode._component._parentDom = originalParent;
			}
		}
	}

	return vnode;
}

// having custom inheritance instead of a class here saves a lot of bytes
function createSuspense() {
	initSuspenseHooks();

	function Suspense() {
		// we do not call super here to golf some bytes...
		this._pendingSuspensionCount = 0;
		this._suspenders = null;
		this._detachOnNextRender = null;
		// Terminal-state bookkeeping for the current suspension episode:
		// `pending` while events are outstanding, `resolved` once every event
		// settled successfully, `failed` as soon as one promise rejects.
		this._alive = true;
		this._suspenseStatus = null;
		this._suspenseGeneration = 0;
		this._suspenseEpisodeFailed = false;
	}

	// Things we do here to save some bytes but are not proper JS inheritance:
	// - call `new Component()` as the prototype
	// - do not set `Suspense.prototype.constructor` to `Suspense`
	Suspense.prototype = new Component();

	/**
	 * All events of the current episode settled. Reveal the real subtree and
	 * re-render the suspenders that are still mounted, reusing the stable
	 * parked vnode/DOM anchor; the fallback is dropped by the normal diff.
	 * @this {import('./internal').SuspenseComponent}
	 */
	Suspense.prototype._completeSuspension = function () {
		this._pendingSuspensionCount = 0;
		this._suspenseStatus = this._suspenseEpisodeFailed ? 'failed' : 'resolved';

		// If the suspension was during hydration we don't need to restore the
		// suspended children into the _children array
		if (this.state._suspended) {
			const suspendedVNode = this.state._suspended;
			this._vnode._children[0] = removeOriginal(
				suspendedVNode,
				suspendedVNode._component._parentDom,
				suspendedVNode._component._originalParentDom
			);
		}

		this.setState({ _suspended: (this._detachOnNextRender = null) });

		let suspended;
		while ((suspended = this._suspenders.pop())) {
			// Skip suspenders unmounted meanwhile: unmount() nulls
			// _globalContext, and a dead vnode can't be re-rendered.
			if (suspended._globalContext) {
				// Restore the parent DOM captured before parking so forceUpdate
				// renders into the live container again.
				if (suspended._suspenseParentDom != null) {
					suspended._parentDom = suspended._suspenseParentDom;
				}
				suspended.forceUpdate();
			}
		}
	};

	/**
	 * @this {import('./internal').SuspenseComponent}
	 * @param {Promise} promise The thrown promise
	 * @param {import('./internal').VNode<any, any>} suspendingVNode The suspending component
	 * @param {import('./internal').VNode<any, any>} [oldVNode]
	 */
	Suspense.prototype._childDidSuspend = function (
		promise,
		suspendingVNode,
		oldVNode
	) {
		// Direct calls (and races with unmount) must not revive a dead boundary.
		if (this._alive === false) return;

		const suspendingComponent = suspendingVNode._component;

		if (this._suspenders == null) {
			this._suspenders = [];
		}
		this._suspenders.push(suspendingComponent);

		// Open a new episode once every event of the previous one settled. The
		// generation token invalidates callbacks from superseded episodes.
		if (this._pendingSuspensionCount === 0) {
			this._suspenseGeneration++;
			this._suspenseStatus = 'pending';
			this._suspenseEpisodeFailed = false;
		}
		const generation = this._suspenseGeneration;

		// Each event settles at most once: the promise reaction and the
		// unmount cancellation share this guard.
		let settled = false;

		// Invoked synchronously by the `options.unmount` hook when the
		// suspending component is removed before its promise settles.
		const cancel = () => settle('fulfilled');

		/** @param {'fulfilled' | 'rejected'} outcome */
		const settle = (outcome, reason) => {
			if (settled) return;
			settled = true;

			// Only clear the cancel slot when it still belongs to this event; a
			// newer suspension on the same component has overwritten it.
			if (suspendingComponent._onResolve === cancel) {
				suspendingComponent._onResolve = null;
			}

			// Late result for a boundary that unmounted or moved to a newer
			// episode: ignore it entirely, no state or DOM update.
			if (this._alive === false || generation !== this._suspenseGeneration) {
				return;
			}

			if (outcome === 'rejected') {
				this._suspenseEpisodeFailed = true;
				this._suspenseStatus = 'failed';
				// Remember the reason so a retried re-throw of this settled
				// promise is routed as an error instead of suspending again.
				rejectedSuspensions.set(promise, {
					reason,
					reported: false
				});
			}

			if (--this._pendingSuspensionCount > 0) return;
			this._completeSuspension();
		};

		const onFulfilled = () => settle('fulfilled');
		const onRejected = reason => settle('rejected', reason);

		suspendingComponent._onResolve = cancel;

		// Store and null _parentDom to prevent setState/forceUpdate from
		// scheduling renders while suspended. Render would be a no-op anyway
		// since process() checks _parentDom, but this avoids queue churn.
		const originalParentDom = suspendingComponent._parentDom;
		suspendingComponent._parentDom = null;
		suspendingComponent._suspenseParentDom = originalParentDom;

		/**
		 * We do not set `suspended: true` during hydration because we want the actual markup
		 * to remain on screen and hydrate it when the suspense actually gets resolved.
		 * While in non-hydration cases the usual fallback -> component flow would occur.
		 */
		if (
			this._pendingSuspensionCount++ === 0 &&
			!(suspendingVNode._flags & MODE_HYDRATE)
		) {
			this.setState({
				_suspended: (this._detachOnNextRender = this._vnode._children[0])
			});
		}
		promise.then(onFulfilled, onRejected);
	};

	Suspense.prototype.componentWillUnmount = function () {
		// Mark the boundary dead and invalidate every in-flight episode
		// callback; late promise settlements then become no-ops.
		this._alive = false;
		this._suspenseGeneration++;
		this._suspenders = [];
		if (this.state._suspended) this._vnode._children[0] = this.state._suspended;
	};

	/**
	 * @this {import('./internal').SuspenseComponent}
	 * @param {import('./internal').SuspenseComponent["props"]} props
	 * @param {import('./internal').SuspenseState} state
	 */
	Suspense.prototype.render = function (props, state) {
		// Ids inside a boundary come from its own counter, so they don't depend
		// on when it resolves on the server or hydrates on the client.
		this._mask || (this._mask = [useId(), 0]);

		if (this._detachOnNextRender) {
			// When the Suspense's _vnode was created by a call to createVNode
			// (i.e. due to a setState further up in the tree)
			// it's _children prop is null, in this case we "forget" about the parked vnodes to detach
			if (this._vnode._children) {
				const detachedParent = document.createElement('div');
				const detachedComponent = this._vnode._children[0]._component;
				this._vnode._children[0] = detachedClone(
					this._detachOnNextRender,
					detachedParent,
					(detachedComponent._originalParentDom = detachedComponent._parentDom)
				);
			}

			this._detachOnNextRender = null;
		}

		return [
			createElement(Fragment, null, state._suspended ? null : props.children),
			state._suspended && createElement(Fragment, null, props.fallback)
		];
	};

	return Suspense;
}

export const Suspense = /* @__PURE__ */ createSuspense();

export function lazy(loader) {
	let prom;
	let component = null;
	let error;
	let resolved;

	function Lazy(props) {
		if (!prom) {
			prom = loader();
			prom.then(
				exports => {
					if (exports) {
						component = exports.default || exports;
					}
					resolved = true;
				},
				e => {
					error = e;
					resolved = true;
				}
			);
		}

		if (error) {
			throw error;
		}

		if (!resolved) {
			throw prom;
		}

		return component ? createElement(component, props) : null;
	}

	Lazy.displayName = 'Lazy';
	return Lazy;
}
