import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StaffManagementCard } from '../components/StaffManagementCard';
import { ForgotPasswordPanel } from '../components/ForgotPasswordPanel';

describe('Admin Staff Management & Cognito Forgot Password', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('hides StaffManagementCard from non-admin staff users', () => {
    const { container } = render(<StaffManagementCard isAdmin={false} />);
    expect(container.firstChild).toBeNull();
  });

  it('allows admin to create, list, and delete staff accounts', async () => {
    let staffStore = [];
    globalThis.fetch = vi.fn((url, options = {}) => {
      if (url.endsWith('/staff') && (!options.method || options.method === 'GET')) {
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ ok: true, data: { staff: staffStore, provider: 'aws_cognito' } }),
        });
      }
      if (url.endsWith('/staff') && options.method === 'POST') {
        const body = JSON.parse(options.body);
        const created = {
          username: 'uid-staff-1',
          name: body.name,
          email: body.email.toLowerCase(),
          status: 'CONFIRMED',
          role: 'staff',
          source: 'cognito',
        };
        staffStore = [created];
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ ok: true, data: created }),
        });
      }
      if (url.includes('/staff?username=') && options.method === 'DELETE') {
        staffStore = [];
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ ok: true, data: { deleted: true } }),
        });
      }
      return Promise.resolve({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ ok: true, data: {} }),
      });
    });

    render(<StaffManagementCard isAdmin={true} />);

    fireEvent.change(screen.getByLabelText(/Full Name/i), {
      target: { value: 'Meera Gate Staff' },
    });
    fireEvent.change(screen.getByLabelText(/Staff Email/i), {
      target: { value: 'meera.staff@gmail.com' },
    });
    fireEvent.change(screen.getByLabelText(/Initial Password/i), {
      target: { value: 'ShaadiStaff@2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Staff Account/i }));

    await waitFor(() => {
      expect(screen.getByText('Meera Gate Staff')).toBeInTheDocument();
      expect(screen.getByText(/Share Credentials with Staff Member/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Delete staff meera.staff@gmail.com/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Delete/i }));

    await waitFor(() => {
      expect(screen.queryByText('Meera Gate Staff')).not.toBeInTheDocument();
    });
  });

  it('completes 2-step Forgot Password flow via Cognito endpoint', async () => {
    globalThis.fetch = vi.fn((url) => {
      if (url.endsWith('/auth/forgot-password')) {
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            ok: true,
            data: { sent: true, delivery: { Destination: 's***@gmail.com' } },
          }),
        });
      }
      if (url.endsWith('/auth/confirm-forgot-password')) {
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ ok: true, data: { reset: true, provider: 'aws_cognito' } }),
        });
      }
      return Promise.resolve({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ ok: true, data: {} }),
      });
    });

    const onSuccess = vi.fn();
    render(<ForgotPasswordPanel isCognito={true} onBack={vi.fn()} onSuccess={onSuccess} />);

    fireEvent.change(screen.getByLabelText(/Staff \/ Coordinator Email/i), {
      target: { value: 'staff@gmail.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Reset Code via AWS Cognito/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/6-Digit Verification Code/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/6-Digit Verification Code/i), {
      target: { value: '654321' },
    });
    fireEvent.change(screen.getByLabelText(/^New Password$/i), {
      target: { value: 'ResetPass@2026' },
    });
    fireEvent.change(screen.getByLabelText(/Confirm New Password/i), {
      target: { value: 'ResetPass@2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Reset Password via AWS Cognito/i }));

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
  });
});
