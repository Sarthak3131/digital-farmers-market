import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function HerbsPage() {
  return (
    <CatalogLayout
      fixedCategory="Herbs"
      title="Fresh Culinary Herbs"
      subtitle="Fragrant freshly cut culinary herbs harvested hours prior to delivery for optimal flavor."
      icon="🌿"
      showCategoryTabs={false}
    />
  );
}
