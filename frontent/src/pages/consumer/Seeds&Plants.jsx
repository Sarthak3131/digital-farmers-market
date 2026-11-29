import React from 'react';
import CatalogLayout from '../../components/consumer/CatalogLayout';

export default function SeedsPage() {
  return (
    <CatalogLayout
      fixedCategory="Seeds"
      title="Seeds & Garden Saplings"
      subtitle="High-germination heirloom crop seeds, garden saplings, and potting essentials."
      icon="🌱"
      showCategoryTabs={false}
    />
  );
}
