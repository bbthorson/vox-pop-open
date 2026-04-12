'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import FocusCard from '@/components/layout/FocusCard';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { RecaptchaVerifier } from '@/lib/firebase/client';
import { Loader2, CheckCircle, Mail, Phone, ShieldCheck } from 'lucide-react';

type Step = 'email' | 'email_sent' | 'phone' | 'otp' | 'success';

export default function LinkPhonePage() {
  const { user, auth, authService } = useAuth();
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const recaptchaRef = useRef<HTMLDivElement>(null);
  const recaptchaVerifierRef = useRef<InstanceType<typeof RecaptchaVerifier> | null>(null);

  // Check if user arrived via magic link
  useEffect(() => {
    if (!authService) return;

    const url = window.location.href;
    const savedEmail = window.localStorage.getItem('linkPhoneEmail');

    if (authService.isSignInWithEmailLink(url) && savedEmail) {
      setLoading(true);
      setEmail(savedEmail);
      authService.signInWithMagicLink(savedEmail, url)
        .then(() => {
          window.localStorage.removeItem('linkPhoneEmail');
          // Clean the URL
          window.history.replaceState({}, '', window.location.pathname);
          setStep('phone');
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : 'Failed to verify email link');
          setStep('email');
        })
        .finally(() => setLoading(false));
    }
  }, [authService]);

  // If user is already signed in (e.g. navigated here while logged in), skip to phone step
  useEffect(() => {
    if (user && step === 'email') {
      setStep('phone');
    }
  }, [user, step]);

  const handleSendMagicLink = useCallback(async () => {
    if (!authService || !email.trim()) return;

    setLoading(true);
    setError(null);
    try {
      window.localStorage.setItem('linkPhoneEmail', email);
      await authService.sendMagicLink(email);
      setStep('email_sent');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send magic link');
    } finally {
      setLoading(false);
    }
  }, [authService, email]);

  const handleSendPhoneOtp = useCallback(async () => {
    if (!authService || !auth) return;

    const digits = phone.replace(/\D/g, '');
    if (digits.length !== 10) {
      setError('Please enter a 10-digit US phone number.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      // Set up recaptcha
      if (!recaptchaVerifierRef.current && recaptchaRef.current) {
        recaptchaVerifierRef.current = new RecaptchaVerifier(auth, recaptchaRef.current, {
          size: 'invisible',
        });
      }

      const fullPhone = `+1${digits}`;
      const confirmation = await authService.signInWithPhoneNumber(fullPhone, recaptchaVerifierRef.current!);
      setVerificationId(confirmation.verificationId);
      setStep('otp');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send verification code';
      if (message.includes('too-many-requests')) {
        setError('Too many attempts. Please wait a few minutes before trying again.');
      } else {
        setError(message);
      }
      // Reset recaptcha on error
      recaptchaVerifierRef.current = null;
    } finally {
      setLoading(false);
    }
  }, [authService, auth, phone]);

  const handleVerifyAndLink = useCallback(async () => {
    if (!authService || !user || !verificationId) return;

    if (otp.length !== 6) {
      setError('Please enter the 6-digit code.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const credential = authService.createPhoneCredential(verificationId, otp);
      await authService.linkWithCredential(user, credential);
      setStep('success');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to link phone number';
      if (message.includes('invalid-verification-code')) {
        setError('The code you entered is incorrect. Please try again.');
        setOtp('');
      } else if (message.includes('credential-already-in-use')) {
        setError('This phone number is already linked to another account. Please contact support.');
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  }, [authService, user, verificationId, otp]);

  return (
    <FocusCard size="compact" title="Link Your Phone" description="Connect your phone number to your existing Vox Pop account">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl flex items-center gap-2">
            {step === 'email' && <><Mail className="h-5 w-5" /> Sign In with Email</>}
            {step === 'email_sent' && <><Mail className="h-5 w-5" /> Check Your Email</>}
            {step === 'phone' && <><Phone className="h-5 w-5" /> Enter Phone Number</>}
            {step === 'otp' && <><ShieldCheck className="h-5 w-5" /> Verify Code</>}
            {step === 'success' && <><CheckCircle className="h-5 w-5 text-success" /> Phone Linked!</>}
          </CardTitle>
          <CardDescription>
            {step === 'email' && 'First, sign in to verify your existing account.'}
            {step === 'email_sent' && `We sent a sign-in link to ${email}. Click the link, then come back here.`}
            {step === 'phone' && 'Now enter the phone number you want to use on the mobile app.'}
            {step === 'otp' && 'Enter the 6-digit code we sent to your phone.'}
            {step === 'success' && 'Your phone number is now linked. You can sign in with your phone on the mobile app.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error && (
            <div className="mb-4 p-3 bg-destructive/10 text-destructive text-sm rounded-md">
              {error}
            </div>
          )}

          {step === 'email' && (
            <form onSubmit={(e) => { e.preventDefault(); handleSendMagicLink(); }} className="space-y-4">
              <Input
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoFocus
              />
              <Button type="submit" className="w-full" disabled={loading || !email.trim()}>
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Send Sign-In Link'}
              </Button>
            </form>
          )}

          {step === 'email_sent' && (
            <div className="space-y-4 text-center">
              <p className="text-sm text-muted-foreground">
                Didn&apos;t receive it? Check your spam folder or try again.
              </p>
              <Button variant="outline" onClick={() => { setStep('email'); setError(null); }}>
                Try Again
              </Button>
            </div>
          )}

          {step === 'phone' && (
            <form onSubmit={(e) => { e.preventDefault(); handleSendPhoneOtp(); }} className="space-y-4">
              <div className="flex gap-2">
                <div className="flex items-center px-3 border rounded-md bg-muted text-sm">
                  +1
                </div>
                <Input
                  type="tel"
                  placeholder="(555) 123-4567"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  maxLength={14}
                  autoFocus
                />
              </div>
              <Button type="submit" className="w-full" disabled={loading}>
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Send Verification Code'}
              </Button>
              <div ref={recaptchaRef} />
            </form>
          )}

          {step === 'otp' && (
            <form onSubmit={(e) => { e.preventDefault(); handleVerifyAndLink(); }} className="space-y-4">
              <Input
                type="text"
                inputMode="numeric"
                placeholder="123456"
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                maxLength={6}
                autoFocus
              />
              <Button type="submit" className="w-full" disabled={loading || otp.length !== 6}>
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Link Phone Number'}
              </Button>
              <Button variant="ghost" className="w-full" onClick={() => { setStep('phone'); setOtp(''); setError(null); }}>
                Use a different number
              </Button>
            </form>
          )}

          {step === 'success' && (
            <div className="space-y-4 text-center">
              <p className="text-sm text-muted-foreground">
                Go back to the Vox Pop mobile app and sign in with your phone number. Your account, prompts, and replies are all connected.
              </p>
            </div>
          )}
        </CardContent>
      </Card>
    </FocusCard>
  );
}
