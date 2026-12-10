import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { LOCAL_LOGIN_RECOVERY_PATH } from "./localLoginPath";

/**
 * Link to the local login override, shown under an error that asks for one.
 *
 * Recovery target (#11638): LOCAL_LOGIN_RECOVERY_PATH (/support#local-login-override). The backend
 * only raises this error when disable_auth is on, and then main.tsx sets
 * needsAuth=false, so /support is reachable signed out here. With sign-in
 * required the 401 differs and this link is not shown.
 * See main.supportRoute.test.tsx and DataAdmin.test.tsx.
 */
export default function LocalLoginRecoveryLink({ error }: { error: string }) {
  const { t } = useTranslation();
  if (!error.includes("No local login override is configured")) return null;
  return (
    <Link
      className="mt-2 inline-block text-blue-600 hover:underline"
      to={LOCAL_LOGIN_RECOVERY_PATH}
    >
      {t("dataadmin.configureLocalLogin")}
    </Link>
  );
}
