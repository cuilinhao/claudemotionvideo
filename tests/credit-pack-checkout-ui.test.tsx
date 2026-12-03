// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from '../src/App';

const buyer = {id: 'buyer', email: 'buyer@example.com', credits: 0, singleVideoGenerations: 0, plan: 'free', subscriptionStatus: null};
const checkoutPath = '/api/billing/checkout-credit-pack';
const checkoutError = 'The credit pack payment service is temporarily unavailable.';

function mockCheckout({signedIn = true, enabled = true, reject = false} = {}) {
  const checkouts: string[] = [];
  const destinations: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/me') return Response.json({
      user: signedIn ? buyer : null, billingEnabled: false, singleVideoEnabled: false,
      creditPackEnabled: enabled, providers: {email: true, google: false},
    });
    if (url === '/api/credits') return Response.json({credits: 0, ledger: []});
    if (url === '/api/auth/sign-in/magic-link') {
      destinations.push(JSON.parse(String(init?.body)).callbackURL);
      return Response.json({ok: true});
    }
    if (url === '/api/auth/login') {
      signedIn = true;
      return Response.json({user: buyer});
    }
    if (url.startsWith('/api/billing/checkout')) {
      checkouts.push(`${init?.method} ${url}`);
      return reject ? Response.json({error: checkoutError}, {status: 503}) : Response.json({url: '#checkout-opened'});
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  return {checkouts, destinations};
}

function creditPackButton(container: ParentNode) {
  const button = [...container.querySelectorAll('button')].find(node => node.textContent?.includes('Buy 400 credits'));
  expect(button).toBeDefined();
  return button!;
}

function enterSignInValue(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', {bubbles: true}));
}

async function submitSignIn() {
  await act(async () => { document.querySelector('dialog.signin form')!.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})); });
}

async function withApp(path: string, exercise: (container: HTMLDivElement) => Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  history.replaceState(null, '', path);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BrowserRouter><App /></BrowserRouter>));
    await exercise(container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}

beforeEach(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) { this.open = true; },
    });
  }
});
afterEach(() => vi.unstubAllGlobals());

it('preserves the static Pricing pack through sign-in and opens checkout without a subscription', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  history.replaceState(null, '', '/pricing#credit-pack');
  const html = readFileSync('reference/pages/pricing/index.html', 'utf8');
  const page = new DOMParser().parseFromString(html, 'text/html');
  document.body.replaceChildren(...page.body.children);
  const pricingScript = [...document.scripts].find(script => script.textContent.includes('selectPurchaseLink'));
  new Function(pricingScript!.textContent)();
  const {checkouts, destinations} = mockCheckout({signedIn: false});
  await act(async () => { await import('../src/reference-main'); });

  const button = document.querySelector<HTMLButtonElement>('[data-checkout="credit-pack"]');
  expect(button).not.toBeNull();
  expect(button!.closest('[hidden]')).toBeNull();
  await act(async () => { button!.click(); });
  expect(checkouts).toEqual([]);
  expect(document.querySelector<HTMLDialogElement>('dialog.signin')?.open).toBe(true);
  await act(async () => { enterSignInValue('#signin-email', buyer.email); });
  await submitSignIn();
  expect(destinations).toEqual(['/pricing?checkout=credit-pack']);

  const passwordButton = [...document.querySelectorAll('dialog button')].find(node => node.textContent === 'Use a password instead')!;
  await act(async () => { passwordButton.click(); });
  await act(async () => { enterSignInValue('#signin-password', 'test-password-123'); });
  await submitSignIn();
  expect(checkouts).toEqual([`POST ${checkoutPath}`]);
  expect(location.hash).toBe('#checkout-opened');
});

it('resumes checkout after an authenticated Pricing callback and surfaces the server error', async () => {
  const {checkouts} = mockCheckout({reject: true});
  await withApp('/pricing?checkout=credit-pack', async container => {
    expect(checkouts).toEqual([`POST ${checkoutPath}`]);
    expect(location.search).toBe('');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(checkoutError);
    const button = creditPackButton(container);
    expect(button.disabled).toBe(false);
    await act(async () => { button.click(); });
    expect(checkouts).toEqual([`POST ${checkoutPath}`, `POST ${checkoutPath}`]);
  });
});

it('passes the React Pricing choice to email sign-in without starting guest checkout', async () => {
  const {checkouts, destinations} = mockCheckout({signedIn: false});
  await withApp('/pricing', async container => {
    await act(async () => { creditPackButton(container).click(); });
    expect(container.querySelector('dialog')?.open).toBe(true);
    await act(async () => { enterSignInValue('#signin-email', buyer.email); });
    await submitSignIn();
    expect(destinations).toEqual(['/pricing?checkout=credit-pack']);
    expect(checkouts).toEqual([]);
  });
});

it('shows an unavailable credit pack without requesting checkout', async () => {
  const {checkouts} = mockCheckout({enabled: false});
  await withApp('/pricing?checkout=credit-pack', async container => {
    expect(container.textContent).toContain('Credit pack checkout is being configured');
    expect(creditPackButton(container).disabled).toBe(true);
    expect(checkouts).toEqual([]);
  });
});

it('allows a free account to use the independently enabled credit pack checkout', async () => {
  const {checkouts} = mockCheckout();
  await withApp('/account', async container => {
    await act(async () => { creditPackButton(container).click(); });
    expect(checkouts).toEqual([`POST ${checkoutPath}`]);
    expect(location.hash).toBe('#checkout-opened');
  });
});
