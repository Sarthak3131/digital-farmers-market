import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function OrganicPage() {
  return (
    <CatalogLayout
      fixedCategory="Organic"
      title="Organic Farm Produce"
      subtitle="Pure, chemical-free farm staples cultivated strictly without synthetic pesticides or fertilizers."
      icon="🌿"
      showCategoryTabs={false}
    />
  );
}
