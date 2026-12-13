import * as vscode from 'vscode';

import { formatMinorUnits } from '@ateva/shared';

export class StatusBar {
  private bar?: vscode.StatusBarItem;
  private sandbox = false;
  private environmentMismatch = false;
  private lastEarnings?: { amountMinor: bigint; currency: string };
  private lastKnownAuth?: boolean;

  register(context: vscode.ExtensionContext, environmentKind = 'production') {
    this.sandbox = environmentKind === 'sandbox';
    this.bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
    this.setLoggedIn();
    this.bar.show();
    context.subscriptions.push(this.bar);
  }

  showAdServing() {
    if (this.bar) {
      this.bar.text = this.environmentMismatch ? this.mismatchLabel() : this.label('showing ad');
    }
  }

  showEnvironmentMismatch(clientKind: string, serverKind: string): void {
    this.environmentMismatch = true;
    if (!this.bar) return;
    this.bar.text = '$(warning) Ateva: ENVIRONMENT MISMATCH';
    this.bar.tooltip = `Environment mismatch: client=${clientKind}, server=${serverKind}. Check the API URL and environment setting.`;
    this.bar.command = 'ateva.openDashboard';
  }

  clearEnvironmentMismatch(authenticated?: boolean): void {
    if (!this.environmentMismatch) return;
    this.environmentMismatch = false;
    if (authenticated === false || (authenticated === undefined && this.lastKnownAuth === false)) {
      this.setLoggedOut();
      return;
    }
    this.showIdle();
  }

  showRewardsUnavailable() {
    if (this.bar) {
      this.bar.text = this.environmentMismatch
        ? this.mismatchLabel()
        : this.sandbox
          ? '$(info) Ateva [SANDBOX]: test credits only'
          : '$(info) Ateva: rewards unavailable';
      this.bar.tooltip = this.environmentMismatch
        ? 'Environment mismatch: check the API URL and environment setting.'
        : this.sandbox
          ? 'Sandbox: test credits only; no cash value.'
          : 'Wait detected. Rewards are not enabled in this launch mode.';
      this.bar.command = 'ateva.showEarnings';
    }
  }

  showIdle() {
    if (this.lastEarnings) {
      this.setEarnings(this.lastEarnings.amountMinor, this.lastEarnings.currency);
      return;
    }
    this.setLoggedIn();
  }

  isEnvironmentVerified(): boolean {
    return !this.environmentMismatch;
  }

  setLoggedIn() {
    this.lastKnownAuth = true;
    if (!this.bar) return;
    this.bar.text = this.environmentMismatch ? this.mismatchLabel() : this.label('idle');
    this.bar.tooltip = this.sandbox
      ? 'Sandbox: test credits only; no cash value. Click for details.'
      : 'Ateva click to view earnings';
    this.bar.command = 'ateva.showEarnings';
  }

  /**
   * Display available balance in the status bar. Formats minor units using
   * the per-currency exponent (e.g. /100 for USD, /1 for JPY, /1000 for BHD)
   * so zero-decimal and 3-decimal currencies render correctly.
   */
  setEarnings(amountMinor: bigint, currency: string) {
    this.lastKnownAuth = true;
    this.lastEarnings = { amountMinor, currency };
    if (this.bar) {
      this.bar.text = this.environmentMismatch
        ? this.mismatchLabel()
        : this.sandbox
          ? `$(zap) Ateva [SANDBOX]: ${formatMinorUnits(amountMinor, currency)}`
          : `$(zap) Ateva: ${formatMinorUnits(amountMinor, currency)}`;
      this.bar.tooltip = this.sandbox
        ? `Sandbox test credits only; no cash value. Click for balance details.`
        : `Click for balance details`;
      this.bar.command = 'ateva.showEarnings';
    }
  }

  setLoggedOut() {
    this.lastKnownAuth = false;
    this.lastEarnings = undefined;
    if (this.bar) {
      this.bar.text = this.environmentMismatch ? this.mismatchLabel() : this.label('logged out');
      this.bar.tooltip = this.sandbox
        ? 'Sandbox environment: log in for test credits.'
        : 'Log in to Ateva';
      this.bar.command = 'ateva.login';
    }
  }

  setUntrusted() {
    if (this.bar) {
      this.bar.text = '$(shield) Ateva: untrusted workspace';
      this.bar.tooltip =
        'Ads, telemetry, and API calls are disabled until this workspace is trusted.';
      this.bar.command = 'ateva.showEarnings';
    }
  }

  private label(state: string): string {
    return this.sandbox ? `$(zap) Ateva [SANDBOX]: ${state}` : `$(zap) Ateva: ${state}`;
  }

  private mismatchLabel(): string {
    return '$(warning) Ateva: ENVIRONMENT MISMATCH';
  }
}
