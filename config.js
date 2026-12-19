// Remplace ces deux valeurs par celles de TON projet Supabase :
// Supabase > Project Settings > API (ou "Data API")
//   - Project URL        -> SUPABASE_URL
//   - Publishable key (sb_publishable_...) -> SUPABASE_ANON_KEY
// La clé publishable peut être publique : la sécurité est assurée par les règles RLS du fichier schema.sql.
// Ne mets JAMAIS la clé "secret" ni "service_role" ici.

export const SUPABASE_URL = "https://clulokghrkxysgqsdmzb.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_gRRxVKl9XyNnAKkzRtpyFg_JiP4aau-";

// InfoStock :
//   "simple"  -> liste des produits + boutons « Il en reste peu » / « Plus du tout » (en ce moment)
//   "complet" -> quantités, pointage, matériel prévu, historique des mouvements
//   "off"     -> InfoStock masqué (affiché « Bientôt »)
export const STOCK_MODE = "simple";

// Signature du client en fin d'intervention : mets true pour la remettre
export const SIGNATURE_ENABLED = false;

// Types d'intervention proposés dans le formulaire (modifiable librement)
export const JOB_TYPES = [
  "Installation monocaisse",
  "Installation multicaisse",
  "Panne caisse / PC",
  "PC : lenteur, RAM, disque dur",
  "Panne imprimante",
  "Panne balance",
  "Panne afficheur",
  "Panne tiroir-caisse",
  "Panne TPE / douchette",
  "Réseau / Wi-Fi Unifi",
  "Onduleur / serveur",
  "Dépannage logiciel",
  "Autre"
];

// Notifications push (appli fermée) : clé publique, sans danger à partager.
// La clé privée correspondante est uniquement dans Supabase (20-notifications-push.sql).
export const VAPID_PUBLIC_KEY = "BOb7D3KJ1okN0YpH17-Y4jmN18SOjSV9zrlvdEqZRob1AVKAIwz1cKjdqmTOD5VCaVuCjIWr6sukHwa-WqmeTbU";
