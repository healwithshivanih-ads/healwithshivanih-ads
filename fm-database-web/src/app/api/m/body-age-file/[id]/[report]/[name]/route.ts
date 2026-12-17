/**
 * The body age report files for the phone approve page: the same handler as /api/body-age-file/, served
 * under /api/m/ so the phone login (signed cookie) lets it through instead of the dashboard's Basic auth.
 */
export { GET } from "@/app/api/body-age-file/[id]/[report]/[name]/route";
