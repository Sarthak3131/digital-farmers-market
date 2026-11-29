import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function ExoticFruits() {
  return (
    <CatalogLayout
      fixedCategory="Exotic"
      title="Exotic & Specialty Produce"
      subtitle="Select tropical varieties, dragon fruits, and rare produce grown in specialized orchards."
      icon="🥑"
      showCategoryTabs={false}
    />
  );
}
