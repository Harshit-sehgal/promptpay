const CATEGORY_LABELS: Record<string, string> = {
  developer_tools: 'Developer tools',
  ai_ml: 'AI and ML',
  cloud_infra: 'Cloud infrastructure',
  saas: 'SaaS',
  education: 'Education',
  other: 'Other',
};

export function campaignCategoryLabel(value: string): string {
  return CATEGORY_LABELS[value] ?? value.replace(/_/g, ' ');
}
