import { pageMetadata } from "../siteConfig";

export const metadata = pageMetadata({
  title: "Terms & Conditions",
  description:
    "The terms that govern your use of the Money Nest personal finance app.",
  path: "/terms",
});

export default function TermsPage() {
  return (
    <main className="max-w-4xl mx-auto px-6 py-12 text-gray-800 dark:text-gray-200">
      <h1 className="text-3xl font-bold mb-6">Terms & Conditions</h1>
      <p className="mb-4">
        Welcome to <strong>Money Nest</strong>. By using our website and
        services, you agree to comply with and be bound by the following Terms &
        Conditions. Please read them carefully before using the app.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">1. Use of Service</h2>
      <p className="mb-4">
        Money Nest provides tools for personal money management. You agree to
        use the platform only for lawful purposes and not to misuse the services
        in any way.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">2. Accounts</h2>
      <p className="mb-4">
        You are responsible for maintaining the confidentiality of your account
        and login details. Money Nest is not liable for any loss or damage
        arising from unauthorized access to your account due to your negligence.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">
        3. Financial Disclaimer
      </h2>
      <p className="mb-4">
        Money Nest does not provide financial, investment, or legal advice. All
        data, reports, and insights are for informational purposes only. You are
        solely responsible for your financial decisions.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">
        4. Intellectual Property
      </h2>
      <p className="mb-4">
        All content, logos, and designs on Money Nest are the property of their
        respective owners. You may not copy, distribute, or reproduce any part
        of the platform without permission.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">5. Termination</h2>
      <p className="mb-4">
        We reserve the right to suspend or terminate your access to Money Nest
        if you violate these Terms & Conditions or engage in fraudulent or
        harmful activity.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">
        6. Limitation of Liability
      </h2>
      <p className="mb-4">
        Money Nest is not responsible for any direct, indirect, or consequential
        damages resulting from the use of our services.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">7. Changes to Terms</h2>
      <p className="mb-4">
        We may update these Terms & Conditions at any time. Continued use of the
        platform after updates constitutes acceptance of the new terms.
      </p>

      <h2 className="text-2xl font-semibold mt-8 mb-3">8. Contact Us</h2>
      <p>
        If you have any questions about these Terms & Conditions, please contact
        us at{" "}
        <a
          href="mailto:support@codolve.com"
          className="text-indigo-600 dark:text-indigo-300 underline"
        >
          support@codolve.com
        </a>
        .
      </p>
    </main>
  );
}
