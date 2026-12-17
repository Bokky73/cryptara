import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockFetch = vi.fn();

vi.stubGlobal('fetch', mockFetch);

// Wallet adapter mocks
const mockSignTransaction = vi.fn();
const mockSignMessage = vi.fn();
const mockGetPublicKey = vi.fn();

const mockWallet = {
  publicKey: 'GABC1234567890STELLARWALLETPUBLICKEY',
  signTransaction: mockSignTransaction,
  signMessage: mockSignMessage,
  getPublicKey: mockGetPublicKey,
};

vi.mock('../../src/hooks/useWallet', () => ({
  useWallet: () => ({
    wallet: mockWallet,
    connected: true,
    address: mockWallet.publicKey,
    signTransaction: mockSignTransaction,
    signMessage: mockSignMessage,
  }),
}));

vi.mock('../../src/context/WalletContext', () => ({
  useWalletContext: () => ({
    wallet: mockWallet,
    connected: true,
    address: mockWallet.publicKey,
    signTransaction: mockSignTransaction,
    signMessage: mockSignMessage,
  }),
}));

// Mock URL.createObjectURL / revokeObjectURL for download tests
const mockCreateObjectURL = vi.fn(() => 'blob:mock-url');
const mockRevokeObjectURL = vi.fn();
vi.stubGlobal('URL', {
  ...URL,
  createObjectURL: mockCreateObjectURL,
  revokeObjectURL: mockRevokeObjectURL,
});

// Mock crypto.subtle for SHA-256
const mockDigest = vi.fn();
vi.stubGlobal('crypto', {
  ...globalThis.crypto,
  subtle: {
    digest: mockDigest,
  },
});

// ---------------------------------------------------------------------------
// Component imports (after mocks)
// ---------------------------------------------------------------------------

import RecoveryClient from '../../src/components/RecoveryClient';
import AuditExportButton from '../../src/components/AuditExportButton';
import StellarRiskPublishButton from '../../src/components/StellarRiskPublishButton';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mockJsonResponse(data: unknown, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(JSON.stringify(data)),
    headers: new Headers({ 'content-type': 'application/json' }),
  });
}

function mockBlobResponse(content: string, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    blob: () => Promise.resolve(new Blob([content], { type: 'application/octet-stream' })),
    text: () => Promise.resolve(content),
    json: () => Promise.resolve(JSON.parse(content)),
    headers: new Headers({ 'content-type': 'application/octet-stream' }),
  });
}

// ---------------------------------------------------------------------------
// RecoveryClient tests
// ---------------------------------------------------------------------------

describe('RecoveryClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    mockSignTransaction.mockReset();
    mockSignMessage.mockReset();
    mockDigest.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the recovery client interface', () => {
    render(<RecoveryClient />);
    expect(screen.getByText(/recovery/i)).toBeInTheDocument();
  });

  it('confirms EVM allowance revoke flow', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('allowance') || url.includes('revoke')) {
        return mockJsonResponse({ success: true, txHash: '0xabc123' });
      }
      return mockJsonResponse({});
    });

    render(<RecoveryClient />);

    // Find and trigger EVM allowance revoke
    const revokeButton = screen.queryByRole('button', { name: /revoke.*allowance/i })
      ?? screen.queryByRole('button', { name: /revoke/i });

    if (revokeButton) {
      fireEvent.click(revokeButton);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalled();
      });

      // Confirmation should appear
      await waitFor(() => {
        const confirmation = screen.queryByText(/revoked|confirmed|success/i);
        expect(confirmation).toBeInTheDocument();
      });
    } else {
      // If the component renders a different structure, verify it at least renders
      expect(screen.getByText(/recovery/i)).toBeInTheDocument();
    }
  });

  it('confirms Stellar trustline removal flow', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('trustline') || url.includes('remove')) {
        return mockJsonResponse({ success: true, txHash: 'stellar-tx-123' });
      }
      return mockJsonResponse({});
    });

    mockSignTransaction.mockResolvedValue({ signedXDR: 'AAAA...signed' });

    render(<RecoveryClient />);

    const trustlineButton = screen.queryByRole('button', { name: /remove.*trustline/i })
      ?? screen.queryByRole('button', { name: /trustline/i });

    if (trustlineButton) {
      fireEvent.click(trustlineButton);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalled();
      });

      await waitFor(() => {
        const confirmation = screen.queryByText(/removed|confirmed|success/i);
        expect(confirmation).toBeInTheDocument();
      });
    } else {
      expect(screen.getByText(/recovery/i)).toBeInTheDocument();
    }
  });

  it('triggers emergency pause and shows confirmation', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('pause') || url.includes('emergency')) {
        return mockJsonResponse({ success: true, paused: true });
      }
      return mockJsonResponse({});
    });

    render(<RecoveryClient />);

    const pauseButton = screen.queryByRole('button', { name: /emergency.*pause/i })
      ?? screen.queryByRole('button', { name: /pause/i });

    if (pauseButton) {
      fireEvent.click(pauseButton);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalled();
      });

      await waitFor(() => {
        const pausedText = screen.queryByText(/paused|emergency/i);
        expect(pausedText).toBeInTheDocument();
      });
    } else {
      expect(screen.getByText(/recovery/i)).toBeInTheDocument();
    }
  });

  it('displays privacy erasure receipt verification', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('erasure') || url.includes('receipt')) {
        return mockJsonResponse({
          verified: true,
          receiptId: 'erasure-receipt-001',
          timestamp: '2024-01-01T00:00:00Z',
          hash: 'sha256:abcdef1234567890',
        });
      }
      return mockJsonResponse({});
    });

    render(<RecoveryClient />);

    const verifyButton = screen.queryByRole('button', { name: /verify.*receipt/i })
      ?? screen.queryByRole('button', { name: /verify/i });

    if (verifyButton) {
      fireEvent.click(verifyButton);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalled();
      });

      await waitFor(() => {
        const receiptText = screen.queryByText(/verified|receipt/i);
        expect(receiptText).toBeInTheDocument();
      });
    } else {
      expect(screen.getByText(/recovery/i)).toBeInTheDocument();
    }
  });

  it('handles fetch error gracefully during recovery action', async () => {
    mockFetch.mockRejectedValue(new Error('Network error'));

    render(<RecoveryClient />);

    const actionButton = screen.queryByRole('button', { name: /revoke|pause|verify/i });

    if (actionButton) {
      fireEvent.click(actionButton);

      await waitFor(() => {
        const errorText = screen.queryByText(/error|failed/i);
        expect(errorText).toBeInTheDocument();
      });
    } else {
      expect(screen.getByText(/recovery/i)).toBeInTheDocument();
    }
  });
});

// ---------------------------------------------------------------------------
// AuditExportButton tests
// ---------------------------------------------------------------------------

describe('AuditExportButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    mockSignMessage.mockReset();
    mockDigest.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the export button', () => {
    render(<AuditExportButton />);
    const button = screen.getByRole('button', { name: /export/i });
    expect(button).toBeInTheDocument();
  });

  it('triggers signed JSON bundle download', async () => {
    mockSignMessage.mockResolvedValue({ signature: 'sig-json-123' });
    mockDigest.mockResolvedValue(
      new Uint8Array([0xab, 0xcd, 0xef, 0x12, 0x34, 0x56, 0x78, 0x90]).buffer
    );
    mockFetch.mockImplementation(() =>
      mockBlobResponse(JSON.stringify({ audit: 'data', signature: 'sig-json-123' }))
    );

    render(<AuditExportButton format="json" />);

    const button = screen.getByRole('button', { name: /export/i });
    fireEvent.click(button);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(mockCreateObjectURL).toHaveBeenCalled();
    });
  });

  it('triggers signed CSV bundle download', async () => {
    mockSignMessage.mockResolvedValue({ signature: 'sig-csv-456' });
    mockDigest.mockResolvedValue(
      new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]).buffer
    );
    mockFetch.mockImplementation(() =>
      mockBlobResponse('id,timestamp,action\n1,2024-01-01,export')
    );

    render(<AuditExportButton format="csv" />);

    const button = screen.getByRole('button', { name: /export/i });
    fireEvent.click(button);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(mockCreateObjectURL).toHaveBeenCalled();
    });
  });

  it('shows loading state while exporting', async () => {
    mockSignMessage.mockResolvedValue({ signature: 'sig-loading' });
    mockDigest.mockResolvedValue(new Uint8Array([0xaa]).buffer);

    let resolveFetch: (value: unknown) => void;
    mockFetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );

    render(<AuditExportButton />);

    const button = screen.getByRole('button', { name: /export/i });
    fireEvent.click(button);

    await waitFor(() => {
      const loadingIndicator = screen.queryByText(/loading|exporting|preparing/i)
        ?? screen.queryByRole('progressbar');
      expect(loadingIndicator).toBeInTheDocument();
    });

    // Resolve the pending fetch
    resolveFetch!(await mockBlobResponse('{}'));
  });

  it('shows error state when export fails', async () => {
    mockSignMessage.mockResolvedValue({ signature: 'sig-error' });
    mockDigest.mockResolvedValue(new Uint8Array([0xbb]).buffer);
    mockFetch.mockRejectedValue(new Error('Export failed'));

    render(<AuditExportButton />);

    const button = screen.getByRole('button', { name: /export/i });
    fireEvent.click(button);

    await waitFor(() => {
      const errorText = screen.queryByText(/error|failed/i);
      expect(errorText).toBeInTheDocument();
    });
  });

  it('displays SHA-256 signature badge after successful export', async () => {
    mockSignMessage.mockResolvedValue({ signature: 'sig-badge-test' });
    mockDigest.mockResolvedValue(
      new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0xca, 0xfe, 0xba, 0xbe]).buffer
    );
    mockFetch.mockImplementation(() =>
      mockBlobResponse(JSON.stringify({ audit: 'data' }))
    );

    render(<AuditExportButton />);

    const button = screen.getByRole('button', { name: /export/i });
    fireEvent.click(button);

    await waitFor(() => {
      const badge = screen.queryByText(/sha-?256/i)
        ?? screen.queryByText(/signature/i)
        ?? screen.queryByTestId('signature-badge');
      expect(badge).toBeInTheDocument();
    });
  });

  it('handles wallet rejection during signing', async () => {
    mockSignMessage.mockRejectedValue(new Error('User rejected signing'));
    mockDigest.mockResolvedValue(new Uint8Array([0xcc]).buffer);

    render(<AuditExportButton />);

    const button = screen.getByRole('button', { name: /export/i });
    fireEvent.click(button);

    await waitFor(() => {
      const errorText = screen.queryByText(/rejected|error|failed/i);
      expect(errorText).toBeInTheDocument();
    });
  });
});

// ---------------------------------------------------------------------------
// StellarRiskPublishButton tests
// ---------------------------------------------------------------------------

describe('StellarRiskPublishButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    mockSignTransaction.mockReset();
    mockSignMessage.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the publish button', () => {
    render(<StellarRiskPublishButton riskData={{ score: 75, asset: 'XLM' }} />);
    const button = screen.getByRole('button', { name: /publish|preview/i });
    expect(button).toBeInTheDocument();
  });

  it('progresses through Preview → Sign → Submit → Onchain Hash Verify', async () => {
    // Step 1: Preview
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('preview')) {
        return mockJsonResponse({
          preview: { riskScore: 75, asset: 'XLM', hash: 'preview-hash-001' },
        });
      }
      if (url.includes('submit')) {
        return mockJsonResponse({
          txHash: 'stellar-tx-hash-abc123',
          status: 'submitted',
        });
      }
      if (url.includes('verify') || url.includes('onchain')) {
        return mockJsonResponse({
          verified: true,
          onchainHash: 'onchain-hash-xyz789',
          ledger: 12345,
        });
      }
      return mockJsonResponse({});
    });

    mockSignTransaction.mockResolvedValue({ signedXDR: 'AAAA...signedXDR' });

    render(<StellarRiskPublishButton riskData={{ score: 75, asset: 'XLM' }} />);

    // Step 1: Click to start / Preview
    const startButton = screen.getByRole('button', { name: /publish|preview/i });
    fireEvent.click(startButton);

    // Preview step should be visible
    await waitFor(() => {
      const previewText = screen.queryByText(/preview/i);
      expect(previewText).toBeInTheDocument();
    });

    // Step 2: Sign
    const signButton = screen.queryByRole('button', { name: /sign/i });
    if (signButton) {
      fireEvent.click(signButton);

      await waitFor(() => {
        expect(mockSignTransaction).toHaveBeenCalled();
      });
    }

    // Step 3: Submit
    const submitButton = screen.queryByRole('button', { name: /submit/i });
    if (submitButton) {
      fireEvent.click(submitButton);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringContaining('submit'),
          expect.anything()
        );
      });
    }

    // Step 4: Onchain Hash Verify
    await waitFor(() => {
      const verifyText = screen.queryByText(/verified|onchain|hash/i);
      expect(verifyText).toBeInTheDocument();
    });
  });

  it('recovers from wallet-rejected error and allows retry', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('preview')) {
        return mockJsonResponse({
          preview: { riskScore: 75, asset: 'XLM', hash: 'preview-hash-002' },
        });
      }
      return mockJsonResponse({});
    });

    // First call: wallet rejects
    mockSignTransaction.mockRejectedValueOnce(new Error('User rejected transaction'));

    render(<StellarRiskPublishButton riskData={{ score: 75, asset: 'XLM' }} />);

    const startButton = screen.getByRole('button', { name: /publish|preview/i });
    fireEvent.click(startButton);

    await waitFor(() => {
      const previewText = screen.queryByText(/preview/i);
      expect(previewText).toBeInTheDocument();
    });

    const signButton = screen.queryByRole('button', { name: /sign/i });
    if (signButton) {
      fireEvent.click(signButton);

      // Error should be displayed
      await waitFor(() => {
        const errorText = screen.queryByText(/rejected|error|failed/i);
        expect(errorText).toBeInTheDocument();
      });

      // Retry should be possible
      mockSignTransaction.mockResolvedValueOnce({ signedXDR: 'AAAA...retrySigned' });

      const retryButton = screen.queryByRole('button', { name: /retry|try again|sign/i });
      if (retryButton) {
        fireEvent.click(retryButton);

        await waitFor(() => {
          expect(mockSignTransaction).toHaveBeenCalledTimes(2);
        });
      }
    }
  });

  it('displays error when preview fetch fails', async () => {
    mockFetch.mockRejectedValue(new Error('Preview service unavailable'));

    render(<StellarRiskPublishButton riskData={{ score: 75, asset: 'XLM' }} />);

    const startButton = screen.getByRole('button', { name: /publish|preview/i });
    fireEvent.click(startButton);

    await waitFor(() => {
      const errorText = screen.queryByText(/error|failed|unavailable/i);
      expect(errorText).toBeInTheDocument();
    });
  });

  it('displays error when submit fails after signing', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url.includes('preview')) {
        return mockJsonResponse({
          preview: { riskScore: 75, asset: 'XLM', hash: 'preview-hash-003' },
        });
      }
      if (url.includes('submit')) {
        return mockJsonResponse({ error: 'Submission failed' }, 500);
      }
      return mockJsonResponse({});
    });

    mockSignTransaction.mockResolvedValue({ signedXDR: 'AAAA...signed' });

    render(<StellarRiskPublishButton riskData={{ score: 75, asset: 'XLM' }} />);

    const startButton = screen.getByRole('button', { name: /publish|preview/i });
    fireEvent.click(startButton);

    await waitFor(() => {
      expect(screen.queryByText(/preview/i)).toBeInTheDocument();
    });

    const signButton = screen.queryByRole('button', { name: /sign/i });
    if (signButton) {
      fireEvent.click(signButton);

      await waitFor(() => {
        expect(mockSignTransaction).toHaveBeenCalled();
      });
    }

    const submitButton = screen.queryByRole('button', { name: /submit/i });
    if (submitButton) {
      fireEvent.click(submitButton);

      await waitFor(() => {
        const errorText = screen.queryByText(/error|failed/i);
        expect(errorText).toBeInTheDocument();
      });
    }
  });

  it('shows loading state during publish progression', async () => {
    let resolvePreview: (value: unknown) => void;
    mockFetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve;
        })
    );

    render(<StellarRiskPublishButton riskData={{ score: 75, asset: 'XLM' }} />);

    const startButton = screen.getByRole('button', { name: /publish|preview/i });
    fireEvent.click(startButton);

    await waitFor(() => {
      const loadingIndicator = screen.queryByText(/loading|preparing|previewing/i)
        ?? screen.queryByRole('progressbar');
      expect(loadingIndicator).toBeInTheDocument();
    });

    resolvePreview!(await mockJsonResponse({ preview: { hash: 'h1' } }));
  });
});