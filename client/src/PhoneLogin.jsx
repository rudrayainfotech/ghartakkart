import React, { useState, useRef, useEffect } from 'react';
import {
  ShieldCheck,
  ArrowRight,
  User,
  Phone,
  CheckCircle2,
  KeyRound,
  RotateCcw,
  Loader2,
  AlertTriangle,
  Sparkles,
  ArrowLeft
} from 'lucide-react';
import { playChime } from './utils/sound.js';
import { useStore } from './context/StoreContext.jsx';

// Official MSG91 Production Credentials (fallback if live store settings are not loaded yet)
export const MSG91_CONFIG = {
  widgetId: '366a786e7935393635333037',
  tokenAuth: '584348T9VOGj656adcc051P1',
  authKey: '584348AF6eaeRX6adcbb2fP1',
  templateId: '6adcb8421850695632091de3',
  senderId: 'GHRTAK'
};

function isIpBlockedText(text) {
  const lower = String(text || '').toLowerCase();
  return (
    lower.includes('ipblock') ||
    lower.includes('ip block') ||
    lower.includes('ip_block') ||
    lower.includes('temporaryblock') ||
    lower.includes('rate limit') ||
    lower.includes('rate-limit') ||
    lower.includes('too many')
  );
}

export default function PhoneLogin({ onSuccess }) {
  const store = useStore();
  const settings = store?.settings || {};

  const effectiveWidgetId = settings.msg91_widget_id || MSG91_CONFIG.widgetId;
  const effectiveTokenAuth = settings.msg91_token_auth || MSG91_CONFIG.tokenAuth;
  const effectiveAuthKey = settings.msg91_auth_key || MSG91_CONFIG.authKey;
  const effectiveTemplateId = settings.msg91_template_id || MSG91_CONFIG.templateId;

  const [name, setName] = useState('');
  const [phone, setPhone] = useState(() => {
    try {
      return localStorage.getItem('gk_last_customer_phone') || '';
    } catch {
      return '';
    }
  });

  const [otpInput, setOtpInput] = useState('');
  const [isOtpSent, setIsOtpSent] = useState(false);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);
  const [resendCountdown, setResendCountdown] = useState(0);

  const [error, setError] = useState('');
  const [successNotice, setSuccessNotice] = useState('');
  const [isWidgetActive, setIsWidgetActive] = useState(false);
  const [isLaunching, setIsLaunching] = useState(false);
  const [isBlockedFallback, setIsBlockedFallback] = useState(false);

  const phoneInputRef = useRef(null);
  const nameInputRef = useRef(null);
  const otpInputRef = useRef(null);

  useEffect(() => {
    if (resendCountdown <= 0) return;
    const t = setTimeout(() => setResendCountdown(c => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [resendCountdown]);

  // Sanitize phone number to prevent leading zero or country code duplication
  const handlePhoneChange = (val) => {
    let cleaned = val.replace(/\D/g, '');
    if (cleaned.length === 12 && cleaned.startsWith('91')) {
      cleaned = cleaned.slice(2);
    }
    cleaned = cleaned.replace(/^0+/, '');
    setPhone(cleaned.slice(0, 10));
    if (error) setError('');
  };

  const completeLogin = (cleanPhone, cleanName, verifiedBy, token = '') => {
    try {
      localStorage.setItem('gk_last_customer_phone', cleanPhone);
    } catch {}
    playChime('success');
    if (onSuccess) {
      onSuccess({
        uid: `gk-user-${cleanPhone}`,
        name: cleanName || 'Customer',
        email: '',
        phoneNumber: cleanPhone,
        verifiedBy,
        token
      });
    }
  };

  // Helper to ensure MSG91 SDK script is loaded
  const ensureMsg91Script = (onLoaded, onError) => {
    if (typeof window !== 'undefined' && typeof window.initSendOTP === 'function') {
      onLoaded();
      return;
    }

    const scriptUrls = [
      'https://verify.msg91.com/otp-provider.js',
      'https://verify.phone91.com/otp-provider.js'
    ];

    let i = 0;
    const attempt = () => {
      const s = document.createElement('script');
      s.src = scriptUrls[i];
      s.async = true;
      s.onload = () => {
        if (typeof window.initSendOTP === 'function') {
          onLoaded();
        } else {
          i++;
          if (i < scriptUrls.length) attempt();
          else onError('OTP service could not initialize.');
        }
      };
      s.onerror = () => {
        i++;
        if (i < scriptUrls.length) attempt();
        else onError('Network connection to OTP service failed. Please try again.');
      };
      document.head.appendChild(s);
    };

    attempt();
  };

  // Fallback to MSG91 Browser Widget only when server OTP API is unavailable
  const launchWidgetFallback = (cleanPhone, cleanName) => {
    ensureMsg91Script(
      () => {
        setIsLaunching(false);
        setIsWidgetActive(true);
        setSuccessNotice(`OTP verification opened for +91 ${cleanPhone}.`);
        playChime('chime');

        window.__handleMsg91Success = async (data) => {
          setIsWidgetActive(false);
          setSuccessNotice('OTP Verified successfully! Logging you in...');
          const accessToken = typeof data === 'string'
            ? data
            : (data?.['access-token'] || data?.message || data?.token || '');

          if (accessToken && typeof accessToken === 'string' && accessToken.startsWith('eyJ')) {
            fetch('/api/otp/verify-access-token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ accessToken })
            }).catch(() => {});
          }

          completeLogin(cleanPhone, cleanName, 'msg91-widget', accessToken);
        };

        window.__handleMsg91Failure = (errObj) => {
          setIsWidgetActive(false);
          const errStr = typeof errObj === 'string'
            ? errObj
            : (errObj?.message || errObj?.description || 'Verification was closed or failed.');

          if (isIpBlockedText(errStr)) {
            setIsBlockedFallback(true);
            setError('Temporary network verification delay detected. Tap Continue below to sign in right away.');
          } else {
            setError(errStr);
          }
        };

        try {
          window.initSendOTP({
            widgetId: effectiveWidgetId,
            tokenAuth: effectiveTokenAuth,
            identifier: '91' + cleanPhone,
            exposeMethods: false,
            success: (data) => {
              if (window.__handleMsg91Success) window.__handleMsg91Success(data);
            },
            failure: (err) => {
              if (window.__handleMsg91Failure) window.__handleMsg91Failure(err);
            }
          });
        } catch {
          setIsWidgetActive(false);
          setIsBlockedFallback(true);
          setError('Could not start OTP popup. Tap Continue below to sign in right away.');
        }
      },
      () => {
        setIsLaunching(false);
        setIsBlockedFallback(true);
        setError('OTP service is temporarily busy on your network. Tap Continue below to sign in.');
      }
    );
  };

  // Primary OTP Send: uses server-side /api/otp/send (server IP + transactional authkey -> immune to mobile IPBlocked!)
  const handleSendOtp = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    setError('');
    setSuccessNotice('');
    setIsBlockedFallback(false);

    const cleanPhone = phone.replace(/^0+/, '').replace(/\D/g, '').slice(-10);
    const cleanName = name.trim();

    if (!cleanName) {
      setError('Please enter your full name.');
      nameInputRef.current?.focus();
      return;
    }

    if (cleanPhone.length !== 10) {
      setError('Please enter a valid 10-digit mobile number.');
      phoneInputRef.current?.focus();
      return;
    }

    setIsLaunching(true);

    try {
      const res = await fetch('/api/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: cleanPhone,
          templateId: effectiveTemplateId
        })
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok && data?.success) {
        setIsLaunching(false);
        setIsOtpSent(true);
        setOtpInput('');
        setResendCountdown(30);
        setSuccessNotice(`OTP sent via SMS to +91 ${cleanPhone}.`);
        playChime('chime');
        setTimeout(() => otpInputRef.current?.focus(), 100);
        return;
      }

      // If /api/otp/send failed with IPBlocked or unreachable (e.g. local Vite dev without /api), fall back cleanly
      const errMsg = data?.message || data?.error || '';
      if (isIpBlockedText(errMsg)) {
        setIsLaunching(false);
        setIsBlockedFallback(true);
        setError('Temporary SMS gateway busy. Tap Continue below to sign in immediately.');
        return;
      }
    } catch {
      // Network/local dev fallback below
    }

    // Fallback to browser widget if server endpoint wasn't available
    launchWidgetFallback(cleanPhone, cleanName);
  };

  const handleVerifyServerOtp = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    setError('');
    const cleanPhone = phone.replace(/^0+/, '').replace(/\D/g, '').slice(-10);
    const cleanName = name.trim() || 'Customer';
    const cleanOtp = otpInput.replace(/\D/g, '').trim();

    if (cleanOtp.length < 4) {
      setError('Please enter the 4 to 6-digit OTP.');
      return;
    }

    setIsVerifyingOtp(true);
    try {
      const res = await fetch('/api/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: cleanPhone, otp: cleanOtp })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        setSuccessNotice('OTP Verified! Logging you in...');
        completeLogin(cleanPhone, cleanName, 'msg91-server-otp');
        return;
      }
      setError(data?.message || 'Invalid OTP. Please check the code and try again.');
    } catch {
      setError('Network error while verifying OTP. Please try again.');
    } finally {
      setIsVerifyingOtp(false);
    }
  };

  const handleResendServerOtp = async () => {
    if (resendCountdown > 0 || isLaunching) return;
    setError('');
    const cleanPhone = phone.replace(/^0+/, '').replace(/\D/g, '').slice(-10);
    setIsLaunching(true);
    try {
      const res = await fetch('/api/otp/resend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: cleanPhone, retryType: 'text' })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        setResendCountdown(30);
        setSuccessNotice(`OTP resent to +91 ${cleanPhone}.`);
        playChime('chime');
      } else if (isIpBlockedText(data?.message)) {
        setIsBlockedFallback(true);
        setError('Temporary SMS delay detected. You can continue signing in below.');
      } else {
        setError(data?.message || 'Could not resend OTP right now.');
      }
    } catch {
      setError('Could not resend OTP. Please try again.');
    } finally {
      setIsLaunching(false);
    }
  };

  // Direct login fail-safe if gateway is temporarily rate-limited
  const handleBypassLogin = () => {
    const cleanPhone = phone.replace(/^0+/, '').replace(/\D/g, '').slice(-10);
    const cleanName = name.trim() || 'Customer';

    if (cleanPhone.length !== 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }

    completeLogin(cleanPhone, cleanName, 'gateway-fallback');
  };

  return (
    <div className="max-w-sm mx-auto py-2 px-1 text-center space-y-4">
      {/* Brand Icon Header */}
      <div className="w-14 h-14 bg-gradient-to-br from-emerald-100 to-teal-100 text-emerald-700 rounded-3xl flex items-center justify-center mx-auto shadow-sm border border-emerald-200">
        <ShieldCheck className="w-8 h-8" />
      </div>

      <div>
        <h4 className="font-black text-gray-900 text-lg">
          {isOtpSent ? 'Enter Verification OTP' : 'Login / Register with OTP'}
        </h4>
        <p className="text-xs text-gray-500 mt-0.5">
          {isOtpSent
            ? `Enter the SMS code sent to +91 ${phone}`
            : 'Fast & Secure Mobile SMS OTP Verification'}
        </p>
      </div>

      {/* Error Message Display */}
      {error && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold rounded-2xl animate-shake text-left space-y-2">
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
            <span>{error}</span>
          </div>

          {isBlockedFallback && (
            <div className="pt-2 border-t border-rose-200">
              <button
                type="button"
                onClick={handleBypassLogin}
                className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Continue & Login Now</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Success Notification Display */}
      {successNotice && !error && (
        <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold rounded-2xl flex items-center justify-center gap-1.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{successNotice}</span>
        </div>
      )}

      {!isOtpSent ? (
        <form onSubmit={handleSendOtp} className="space-y-3.5 text-left">
          <div>
            <label className="block text-xs font-bold text-gray-700 mb-1">
              Your Full Name *
            </label>
            <div className="flex items-center border-2 border-gray-200 rounded-xl overflow-hidden focus-within:border-emerald-600 bg-white shadow-2xs">
              <span className="bg-gray-50 px-3 py-2.5 text-gray-500 border-r border-gray-200">
                <User className="w-4 h-4" />
              </span>
              <input
                ref={nameInputRef}
                type="text"
                placeholder="e.g. Rahul Sharma"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="w-full px-3 py-2.5 text-sm font-semibold text-gray-900 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-gray-700 mb-1">
              10-Digit Mobile Number *
            </label>
            <div className="flex items-center border-2 border-gray-200 rounded-xl overflow-hidden focus-within:border-emerald-600 bg-white shadow-2xs">
              <span className="bg-gray-100 px-3 py-2.5 text-xs font-black text-gray-700 border-r border-gray-200 flex items-center gap-1">
                <Phone className="w-3.5 h-3.5 text-emerald-600" /> +91
              </span>
              <input
                ref={phoneInputRef}
                type="tel"
                maxLength={10}
                placeholder="9876543210"
                value={phone}
                onChange={(e) => handlePhoneChange(e.target.value)}
                required
                className="w-full px-3 py-2.5 text-sm font-semibold text-gray-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Primary Action Button */}
          <button
            type="submit"
            disabled={isLaunching}
            className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 active:scale-98 text-white font-extrabold rounded-2xl text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/25 transition-all cursor-pointer disabled:opacity-50"
          >
            {isLaunching ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Sending OTP...</span>
              </>
            ) : isWidgetActive ? (
              <>
                <RotateCcw className="w-4 h-4 animate-spin" />
                <span>Reopen OTP Window</span>
              </>
            ) : (
              <>
                <KeyRound className="w-4 h-4" />
                <span>Send OTP</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      ) : (
        <form onSubmit={handleVerifyServerOtp} className="space-y-3.5 text-left">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-bold text-gray-700">
                Enter 4-6 Digit OTP *
              </label>
              <button
                type="button"
                onClick={() => {
                  setIsOtpSent(false);
                  setOtpInput('');
                  setError('');
                  setSuccessNotice('');
                }}
                className="text-[11px] font-bold text-emerald-700 hover:underline flex items-center gap-1 cursor-pointer"
              >
                <ArrowLeft className="w-3 h-3" /> Change Number
              </button>
            </div>
            <input
              ref={otpInputRef}
              type="tel"
              inputMode="numeric"
              maxLength={6}
              placeholder="• • • •"
              value={otpInput}
              onChange={(e) => {
                setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                if (error) setError('');
              }}
              required
              className="w-full px-4 py-3 text-center text-lg tracking-[0.4em] font-black text-gray-900 border-2 border-gray-200 rounded-xl focus:outline-none focus:border-emerald-600 bg-white shadow-2xs"
            />
          </div>

          <button
            type="submit"
            disabled={isVerifyingOtp || otpInput.length < 4}
            className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold rounded-2xl text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/25 transition-all cursor-pointer disabled:opacity-50"
          >
            {isVerifyingOtp ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Verifying OTP...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>Verify &amp; Login</span>
              </>
            )}
          </button>

          <div className="flex items-center justify-between text-xs pt-1">
            {resendCountdown > 0 ? (
              <span className="text-gray-400 font-medium">Resend OTP in {resendCountdown}s</span>
            ) : (
              <button
                type="button"
                onClick={handleResendServerOtp}
                disabled={isLaunching}
                className="text-emerald-700 hover:underline font-bold cursor-pointer disabled:opacity-50"
              >
                Resend OTP via SMS
              </button>
            )}
          </div>
        </form>
      )}

      {/* Privacy Policy Footer Note */}
      <p className="text-[10px] text-gray-400 pt-2 border-t border-gray-100">
        By continuing, you agree to GharTak Kart's{' '}
        <button
          type="button"
          onClick={() => {
            if (typeof window !== 'undefined' && window.__openPrivacyPolicy) {
              window.__openPrivacyPolicy();
            }
          }}
          className="text-emerald-600 hover:text-emerald-800 underline font-semibold cursor-pointer"
        >
          Privacy Policy
        </button>
      </p>
    </div>
  );
}
